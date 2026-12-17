// admin owner:call / owner:vote / owner:proposals / governance:status against the simulated chain.
import { beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { loadEnv, type Manifest, rsaJwkThumbprint } from '@hana-id/env';
import { KeyPair } from '@near-js/crypto';
import { assertCommandPositionals } from '../lib/admin-args.ts';
import { emailKeyProblem, EXIT_CLIENT_RETIRE_LINE, exitClientsAddCmd, WATCHDOG_PINS_UNREAD, governanceStatus, governanceStatusCmd, isLocalhostPair, issuerIssCmd, OWNER_DRY_RUN_LINE, ownerCallCmd, ownerProposalsCmd, ownerVoteCmd, PASSKEY_LIST_CHANGED, PASSKEY_REMOVAL_LINE, passkeyExpectedList, passkeyOriginsCmd, passkeyPairProblem } from '../lib/admin-owner.ts';
import { parseCli } from '../lib/cli.ts';
import { writeCouncilKey } from '../lib/council.ts';
import { councilPolicy, readPin } from '../lib/sputnik.ts';
import { SimChain } from './sim-chain.ts';
import { fcEntry, fullEntry, keychainKey, NOW, secretFragments, tempRoots, UPDATER, V1_UPDATER } from './sim-fixtures.ts';

const base = loadEnv('sandbox-dev');
const council = base.council!;
const [A, B, C] = council.members as [string, string, string];
const dao = council.dao;
const daoOwned: Manifest = { ...base, owner: dao, ownerKind: 'sputnik' };

let roots: ReturnType<typeof tempRoots>;
let chain: SimChain;
let keys: KeyPair[];
let out: string[];
let rpcCalls: number;

beforeEach(() => {
  published = ['k'];
  roots = tempRoots();
  chain = new SimChain(base.signer, { now: NOW, daoCodeHash: readPin().code_hash });
  keys = [];
  out = [];
  rpcCalls = 0;
  const signerKey = keychainKey(roots.home, base.signer);
  chain.addAccount(base.signer, [fullEntry(signerKey)]);
  for (const member of council.members) {
    const k = KeyPair.fromRandom('ed25519');
    writeCouncilKey(base.name, member, k, roots.secretsRoot);
    chain.addAccount(member, [fullEntry(k)]);
    keys.push(k);
  }
  chain.addDao(dao, councilPolicy(council.members));
  chain.initV2({ owner: dao, governance_delay_ms: 60_000, issuer_key_delay_ms: 120_000, change_delay_ms: 60_000, paused: false });
});

const argv = (a: string[]) =>
  parseCli(a, { strings: ['args', 'gas', 'member', 'approve-with', 'limit'], booleans: ['yes', 'json'] });

const deps = () => {
  const rpc = chain.rpc();
  return {
    rpc: new Proxy(rpc, {
      get(target, p) {
        rpcCalls++;
        return target[p as keyof typeof target];
      },
    }),
    log: (l: string) => out.push(l),
    home: roots.home,
    secretsRoot: roots.secretsRoot,
    now: () => chain.now,
    fetchJwks: async () => ({ keys: published.map((kid) => ({ kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: 'AQAB', e: 'AQAB' })) }),
  };
};
/** The kids Google's (stub) JWKS publishes (reset in beforeEach). */
let published: string[] = [];

describe('admin owner:call', () => {
  it('without --yes prints the proposal and touches nothing', async () => {
    await ownerCallCmd(daoOwned, 'add_watchdog', argv(['--args', '{"account_id":"w.testnet"}', '--approve-with', B]), deps());
    expect(out.join('\n')).toContain(`add_watchdog({"account_id":"w.testnet"}) [DAO proposal on ${dao} by ${A}, approved by ${A} and ${B} in the same run] on ${base.signer}`);
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    expect(rpcCalls).toBe(0);
  });

  it('--yes --approve-with proposes and approves in one command (dev envs)', async () => {
    await ownerCallCmd(daoOwned, 'add_watchdog', argv(['--args', '{"account_id":"w.testnet"}', '--approve-with', B, '--yes']), deps());
    expect(chain.governance?.watchdogs.map((w) => w.account_id)).toEqual(['w.testnet']);
    expect(out.join('\n')).toContain('Done: proposal #0 approved and executed.');
    for (const s of secretFragments(keys)) expect(out.join('\n')).not.toContain(s);
  });

  it('accepts set_retire_delay_ms, the v7 removal wait the upgrade steps set (docs/operations.md)', async () => {
    await ownerCallCmd(daoOwned, 'set_retire_delay_ms', argv(['--args', '{"retire_delay_ms":600000}', '--member', A]), deps());
    expect(out.join('\n')).toContain(`set_retire_delay_ms({"retire_delay_ms":600000}) [DAO proposal on ${dao} by ${A}, then 2 of 3 council approvals] on ${base.signer}`);
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    expect(rpcCalls).toBe(0);
  });

  it('refuses unknown methods, non-object args, bad gas and positionals', async () => {
    await expect(ownerCallCmd(daoOwned, 'create_session', argv([]), deps())).rejects.toThrow('not an owner method');
    await expect(ownerCallCmd(daoOwned, 'pause', argv(['--args', '[1]']), deps())).rejects.toThrow('--args must be a JSON object');
    await expect(ownerCallCmd(daoOwned, 'pause', argv(['--args', '{x']), deps())).rejects.toThrow('--args must be a JSON object');
    await expect(ownerCallCmd(daoOwned, 'pause', argv(['--gas', '400']), deps())).rejects.toThrow('--gas must be between 1 and 250');
    expect(() => assertCommandPositionals('owner:call', [])).toThrow('owner:call takes exactly one <method>');
    expect(() => assertCommandPositionals('owner:vote', ['1', '2'])).toThrow('exactly one <proposal id>');
    expect(() => assertCommandPositionals('owner:proposals', ['x'])).toThrow('Unexpected argument');
  });
});

describe('admin passkey:origins (the contract’s passkey addresses, changed without retyping the list)', () => {
  const pkArgv = (a: string[]) => parseCli(a, { strings: ['gas', 'member', 'approve-with'], multiple: ['add', 'remove'], booleans: ['yes'] });
  const AUTH: [string, string] = ['auth.example', 'https://auth.example'];
  const LOGIN: [string, string] = ['auth.example', 'https://login.auth.example'];
  const WAITING: [string, string] = ['auth.example', 'https://new.auth.example'];
  const pair = (p: readonly string[]) => `${p[0]} ${p[1]}`;
  const sets = () => chain.sent.filter((t) => JSON.stringify(t).includes('set_passkey_origins')).length;
  beforeEach(() => {
    chain.passkeyConfig = { origins: [AUTH, LOGIN], pending: [[...WAITING, NOW + 30_000]] };
  });

  it('with no flag it shows the list, in force and waiting, and sends nothing', async () => {
    await passkeyOriginsCmd(daoOwned, pkArgv([]), deps());
    expect(out).toEqual([
      `Passkey addresses on ${base.signer}: `,
      `  ${pair(AUTH)} (in force)`,
      `  ${pair(LOGIN)} (in force)`,
      `  ${pair(WAITING)} (waiting until ${new Date(NOW + 30_000).toISOString()})`,
    ]);
    chain.passkeyConfig = { origins: [], pending: [] };
    out.length = 0;
    await passkeyOriginsCmd(daoOwned, pkArgv(['--yes']), deps());
    expect(out).toEqual([`Passkey addresses on ${base.signer}: none`]);
    expect(sets()).toBe(0);
  });

  it('an add keeps every pair there is, in force or waiting, with its time; a dry run until --yes', async () => {
    const add = 'auth.example https://app.auth.example:8443';
    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', add, '--approve-with', B]), deps());
    const text = out.join('\n');
    expect(text).toContain(`  ADD    ${add}: counts only after the governance delay`);
    for (const kept of [AUTH, LOGIN]) expect(text).toContain(`  keep   ${pair(kept)} (in force)`);
    expect(text).toContain(`  keep   ${pair(WAITING)} (waiting until`);
    expect(text).not.toContain('REMOVE');
    expect(text).toContain(`set_passkey_origins(${JSON.stringify({ pairs: [AUTH, LOGIN, WAITING, ['auth.example', 'https://app.auth.example:8443']], expected: [AUTH, LOGIN, WAITING] })})`);
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    expect(sets()).toBe(0);
    expect(chain.passkeyConfig).toEqual({ origins: [AUTH, LOGIN], pending: [[...WAITING, NOW + 30_000]] });

    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', add, '--approve-with', B, '--yes']), deps());
    expect(chain.passkeyConfig).toEqual({ origins: [AUTH, LOGIN], pending: [[...WAITING, NOW + 30_000], ['auth.example', 'https://app.auth.example:8443', chain.now + 60_000]] });
    expect(out.at(-1)).toMatch(/approved and executed; 4 pair\(s\) in the list\./u);
    // A fifth is refused here, before any proposal.
    await expect(passkeyOriginsCmd(daoOwned, pkArgv(['--add', 'auth.example https://five.auth.example', '--yes']), deps())).rejects.toThrow('That would be 5 pairs: the contract takes at most 4');
  });

  it('nothing leaves the list unless a --remove names it exactly; a removal says what it does and that it is confirmed before sending', async () => {
    await passkeyOriginsCmd(daoOwned, pkArgv(['--remove', pair(LOGIN), '--approve-with', B]), deps());
    const text = out.join('\n');
    expect(text).toContain(`  REMOVE ${pair(LOGIN)} (in force): stops at once`);
    expect(text).toContain(PASSKEY_REMOVAL_LINE);
    expect(text).toContain(`set_passkey_origins(${JSON.stringify({ pairs: [AUTH, WAITING], expected: [AUTH, LOGIN, WAITING] })})`);
    expect(sets()).toBe(0);
    await passkeyOriginsCmd(daoOwned, pkArgv(['--remove', pair(LOGIN), '--remove', pair(WAITING), '--add', 'auth.example https://x.auth.example', '--approve-with', B, '--yes']), deps());
    expect(chain.passkeyConfig).toEqual({ origins: [AUTH], pending: [['auth.example', 'https://x.auth.example', chain.now + 60_000]] });
    // Not in the list (a near miss included), named twice, in both flags, already there.
    for (const [flags, message] of [
      [['--remove', pair(LOGIN)], /is not in the list: nothing to remove/u],
      [['--remove', 'auth.example https://auth.example/'], /is not in the list/u],
      [['--remove', 'AUTH.example https://auth.example'], /is not in the list/u],
      [['--remove', pair(AUTH), '--remove', pair(AUTH)], /is named twice/u],
      [['--remove', pair(AUTH), '--add', pair(AUTH)], /is named twice/u],
      [['--add', pair(AUTH)], /is already in the list \(in force\)/u],
      [['--add', 'auth.example https://x.auth.example'], /is already in the list \(waiting until/u],
    ] as const) {
      await expect(passkeyOriginsCmd(daoOwned, pkArgv([...flags, '--yes']), deps()), flags.join(' ')).rejects.toThrow(message);
    }
    expect(chain.passkeyConfig?.origins).toEqual([AUTH]);
  });

  it('refuses a mistyped pair, and a localhost pair on any network but testnet', async () => {
    for (const [value, message] of [
      ['auth.example', /one quoted value, "<rp_id> <origin>"/u],
      ['auth.example  https://auth.example', /one quoted value/u],
      ['auth.example https://auth.example extra', /one quoted value/u],
      ['Auth.example https://auth.example', /is not a passkey domain/u],
      ['example https://example', /is not a passkey domain/u],
      ['auth.example http://auth.example', /http is for http:\/\/localhost only/u],
      ['auth.example https://auth.example/path', /not a web address of the form/u],
      ['auth.example https://other.example', /is not on the passkey domain auth.example/u],
      ['auth.example https://evilauth.example', /is not on the passkey domain auth.example/u],
    ] as const) {
      await expect(passkeyOriginsCmd(daoOwned, pkArgv(['--add', value]), deps()), value).rejects.toThrow(message);
    }
    chain.passkeyConfig = { origins: [], pending: [] };
    // Testnet takes a localhost pair (a developer's machine); any other network never does.
    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', 'localhost http://localhost:5173']), deps());
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    const mainnet = { ...daoOwned, network: 'mainnet' } as unknown as Manifest;
    for (const local of ['localhost http://localhost:5173', 'localhost https://localhost', 'localhost http://localhost']) {
      await expect(passkeyOriginsCmd(mainnet, pkArgv(['--add', local, '--yes']), deps()), local).rejects.toThrow(/is a localhost pair: never on mainnet/u);
    }
    expect(isLocalhostPair({ rpId: 'auth.example', origin: 'https://auth.example' })).toBe(false);
    expect(isLocalhostPair({ rpId: 'auth.example', origin: 'https://localhost.auth.example' })).toBe(false);
    expect(passkeyPairProblem({ rpId: 'auth.example', origin: 'https://a.b.auth.example:8443' })).toBeNull();
    expect(sets()).toBe(0);
  });

  it('the list read goes with the call, sorted as the contract sorts it; two proposals written from one reading: the one that runs second is refused by the contract and changes nothing', async () => {
    // By passkey domain, then web address, as bytes (an upper-case letter and a port sort before a lower-case letter).
    expect(passkeyExpectedList([{ rpId: 'b.example', origin: 'https://b.example' }, { rpId: 'auth.example', origin: 'https://z.auth.example' }, { rpId: 'auth.example', origin: 'https://auth.example:8443' }, { rpId: 'auth.example', origin: 'https://auth.example' }])).toEqual([
      ['auth.example', 'https://auth.example'],
      ['auth.example', 'https://auth.example:8443'],
      ['auth.example', 'https://z.auth.example'],
      ['b.example', 'https://b.example'],
    ]);
    chain.passkeyConfig = { origins: [LOGIN, AUTH], pending: [] };
    const one = 'auth.example https://one.auth.example';
    const two = 'auth.example https://two.auth.example';
    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', one, '--yes']), deps());
    expect(out.at(-1)).toContain(`If the list on chain changes before it executes, the contract refuses it ("${PASSKEY_LIST_CHANGED}") and changes nothing; that proposal has then failed: run this command again for a new one.`);
    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', two, '--yes']), deps());
    expect(chain.passkeyConfig).toEqual({ origins: [LOGIN, AUTH], pending: [] });
    const ids = [...out.join('\n').matchAll(/Proposed #(\d+)/gu)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    for (const member of [B, C]) await ownerVoteCmd(daoOwned, ids[0]!, argv(['--member', member, '--yes']), deps());
    const afterFirst = { origins: [LOGIN, AUTH], pending: [['auth.example', 'https://one.auth.example', chain.now + 60_000]] };
    expect(chain.passkeyConfig).toEqual(afterFirst);
    // The second would have dropped the pair the first added. The contract refuses it; the list is as it was.
    out.length = 0;
    await ownerVoteCmd(daoOwned, ids[1]!, argv(['--member', B, '--yes']), deps());
    const second = await ownerVoteCmd(daoOwned, ids[1]!, argv(['--member', C, '--yes']), deps()).then(() => 'voted', (e: unknown) => String(e));
    expect(chain.passkeyConfig).toEqual(afterFirst);
    expect(second).toBe('voted');
    expect(out.at(-1)).toBe(`#${ids[1]!} reached the threshold but its call failed (status Failed).`);
    // Run again from a fresh reading: both additions are there.
    await passkeyOriginsCmd(daoOwned, pkArgv(['--add', two, '--approve-with', B, '--yes']), deps());
    expect(chain.passkeyConfig?.pending.map((p) => p[1])).toEqual(['https://one.auth.example', 'https://two.auth.example']);
  });

  it('a list that changed between the reading shown and the send is not overwritten; a contract without the view is told so', async () => {
    const d = deps();
    let reads = 0;
    const view = d.rpc.view.bind(d.rpc);
    const racing = { ...d, rpc: new Proxy(d.rpc, { get: (t, p) => (p === 'view' ? async (...a: Parameters<typeof view>) => {
      if (a[1] === 'get_passkey_config' && ++reads === 2) chain.passkeyConfig!.origins.push(['auth.example', 'https://late.auth.example']);
      return view(...a);
    } : t[p as keyof typeof t]) }) };
    await expect(passkeyOriginsCmd(daoOwned, pkArgv(['--remove', pair(LOGIN), '--approve-with', B, '--yes']), racing)).rejects.toThrow('The list on chain changed since it was read: nothing was sent');
    expect(sets()).toBe(0);
    chain.passkeyConfig = null;
    await expect(passkeyOriginsCmd(daoOwned, pkArgv([]), deps())).rejects.toThrow();
  });
});

describe('admin exit-clients:add (D1069: an exit client added without retyping the list)', () => {
  const exArgv = (a: string[]) => parseCli(a, { strings: ['gas', 'member', 'approve-with', 'provider', 'aud'], booleans: ['yes'] });
  const GOOGLE: [string, string] = base.watchdog!.pinnedExitClients![0]! as [string, string];
  const EMAIL: [string, string] = ['email', 'hana-home'];
  const PASSKEY: [string, string] = ['passkey', 'hana-home'];
  const pinned: Manifest = { ...daoOwned, watchdog: { ...base.watchdog!, pinnedExitClients: [GOOGLE, EMAIL, PASSKEY] } };
  // Every transaction (a DAO proposal's args are encoded, so count them all: this command sends nothing else).
  const sets = () => chain.sent.length;
  const exits = () => ({ inForce: (chain.config as { exit_clients: unknown }).exit_clients, pending: (chain.config as { pending_exit_clients: unknown }).pending_exit_clients });
  /** The deployed watchdog's /status exit.pinned (D1069): by default the same as `pinned`'s manifest. */
  let deployedPins: [string, string][] | null;
  const exDeps = () => ({ ...deps(), watchdogExitPins: async () => deployedPins });
  beforeEach(() => {
    deployedPins = [GOOGLE, EMAIL, PASSKEY];
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL], pending_exit_clients: [] };
    chain.passkeyConfig = { origins: [['auth.example', 'https://auth.example']], pending: [] };
  });

  it('a dry run shows the list and the whole call; --yes keeps both clients there are and adds passkey hana-home', async () => {
    expect(GOOGLE[0]).toBe('google');
    await exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--approve-with', B]), exDeps());
    const text = out.join('\n');
    expect(text).toContain(`  ${GOOGLE[0]} ${GOOGLE[1]} (in force)`);
    expect(text).toContain('  ADD    passkey hana-home: counts only after the governance delay');
    expect(text).toContain(EXIT_CLIENT_RETIRE_LINE);
    expect(text).toContain(`set_exit_clients(${JSON.stringify({ clients: [GOOGLE, EMAIL, PASSKEY] })})`);
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    expect(sets()).toBe(0);
    await exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--approve-with', B, '--yes']), exDeps());
    expect(exits()).toEqual({ inForce: [GOOGLE, EMAIL], pending: [{ provider: 'passkey', aud: 'hana-home', effective_at_ms: chain.now + 60_000 }] });
    expect(out.at(-1)).toMatch(/approved and executed; passkey hana-home counts after the governance delay/u);
    // Again: already there (waiting), nothing sent.
    out.length = 0;
    const sent = sets();
    expect(sent).toBeGreaterThan(0);
    await exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps());
    expect(out.at(-1)).toMatch(/already an exit client \(waiting until/u);
    expect(sets()).toBe(sent);
    for (const f of secretFragments(keys)) expect(out.join('\n')).not.toContain(f);
  });

  it('keeps a waiting client too, with its time', async () => {
    chain.config = { ...chain.config, exit_clients: [GOOGLE], pending_exit_clients: [{ provider: 'email', aud: 'hana-home', effective_at_ms: NOW + 30_000 }] };
    await exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home']), exDeps());
    expect(out.join('\n')).toContain(`  keep   email hana-home (waiting until ${new Date(NOW + 30_000).toISOString()})`);
    expect(out.join('\n')).toContain(`set_exit_clients(${JSON.stringify({ clients: [GOOGLE, EMAIL, PASSKEY] })})`);
  });

  it('refuses, sending nothing: an unpinned client, another passkey audience, no passkey address in force, a fifth client, a list that changed, bad flags', async () => {
    // sandbox-dev pins the passkey exit client since D1068: the refusal is for a manifest without that pin.
    const unpinned: Manifest = { ...daoOwned, watchdog: { ...base.watchdog!, pinnedExitClients: [GOOGLE, EMAIL] } };
    await expect(exitClientsAddCmd(unpinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps())).rejects.toThrow(/is not in envs\/sandbox-dev\.json watchdog\.pinnedExitClients: pin it there and deploy the watchdog first/u);
    await expect(exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'passkey:s2', '--yes']), exDeps())).rejects.toThrow(/A passkey exit client must be passkey hana-home/u);
    chain.passkeyConfig = { origins: [], pending: [['auth.example', 'https://auth.example', NOW + 30_000]] };
    await expect(exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps())).rejects.toThrow(/No passkey address is in force/u);
    chain.passkeyConfig = { origins: [['auth.example', 'https://auth.example']], pending: [] };
    const full: Manifest = { ...pinned, watchdog: { ...base.watchdog!, pinnedExitClients: [GOOGLE, EMAIL, PASSKEY, ['google', 'x'], ['google', 'y']] } };
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL, ['google', 'x'], ['google', 'y']] };
    await expect(exitClientsAddCmd(full, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps())).rejects.toThrow('That would be 5 exit clients: the contract takes at most 4');
    chain.config = { ...chain.config, exit_clients: undefined };
    await expect(exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home']), exDeps())).rejects.toThrow(/layout v4 or later/u);
    await expect(exitClientsAddCmd(pinned, exArgv(['--aud', 'hana-home']), exDeps())).rejects.toThrow(/--provider is required/u);
    await expect(exitClientsAddCmd(pinned, exArgv(['--provider', 'Passkey', '--aud', 'hana-home']), exDeps())).rejects.toThrow(/--provider is a provider name/u);
    expect(sets()).toBe(0);
    // The list changes between the reading and the send.
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL], pending_exit_clients: [] };
    const d = exDeps();
    let reads = 0;
    const racing = {
      ...d,
      rpc: {
        ...d.rpc,
        chainId: d.rpc.chainId,
        sendTx: d.rpc.sendTx,
        accessKeys: d.rpc.accessKeys,
        account: d.rpc.account,
        view: async <T,>(account: string, method: string, a?: unknown): Promise<T> => {
          if (method === 'get_config' && ++reads === 2) chain.config = { ...chain.config, exit_clients: [GOOGLE] };
          return d.rpc.view<T>(account, method, a as never);
        },
      },
    };
    await expect(exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--approve-with', B, '--yes']), racing)).rejects.toThrow('changed since they were read: nothing was sent');
    expect(sets()).toBe(0);
  });

  it('refuses unless the DEPLOYED watchdog pins the client (its /status), saying it pauses otherwise (D1069)', async () => {
    const run = (d: Parameters<typeof exitClientsAddCmd>[2]) => exitClientsAddCmd(pinned, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--approve-with', B, '--yes']), d);
    deployedPins = [GOOGLE, EMAIL];
    await expect(run(exDeps())).rejects.toThrow(/The deployed watchdog does not pin passkey hana-home .*Deploy the watchdog from this manifest first .*PAUSE THE CONTRACT/u);
    deployedPins = null;
    await expect(run(exDeps())).rejects.toThrow(/does not pin passkey hana-home \(its \/status exit\.pinned: null\)/u);
    await expect(run({ ...deps(), watchdogExitPins: async () => Promise.reject(new Error('could not reach the watchdog')) })).rejects.toThrow(/Can't read the deployed watchdog's exit pins .*pause the contract \(could not reach the watchdog\)/u);
    await expect(run(deps())).rejects.toThrow(WATCHDOG_PINS_UNREAD);
    expect(sets()).toBe(0);
    deployedPins = [GOOGLE, EMAIL, PASSKEY];
    await run(exDeps());
    expect(out).toContain('The deployed watchdog pins passkey hana-home (its /status).');
  });

  it('refuses while another set_exit_clients proposal is open; the same list again reuses its proposal (D1069)', async () => {
    const other: [string, string] = ['google', 'other.apps.googleusercontent.com'];
    const four: Manifest = { ...pinned, watchdog: { ...base.watchdog!, pinnedExitClients: [GOOGLE, EMAIL, PASSKEY, other] } };
    deployedPins = [GOOGLE, EMAIL, PASSKEY, other];
    await exitClientsAddCmd(four, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps());
    expect(out.at(-1)).toMatch(/^Proposed #0: waiting for 2 more approval\(s\)\. .*owner:vote refuses to approve it if the list on chain has changed/u);
    const proposed = sets();
    await expect(exitClientsAddCmd(four, exArgv(['--provider', other[0], '--aud', other[1], '--yes']), exDeps())).rejects.toThrow(/Another set_exit_clients proposal is open \(#0\): reject it first/u);
    expect(sets()).toBe(proposed);
    // The identical call: not a second list, and not proposed again.
    out.length = 0;
    await exitClientsAddCmd(four, exArgv(['--provider', 'passkey', '--aud', 'hana-home', '--yes']), exDeps());
    expect(out.join('\n')).toMatch(/proposal #0 on .* is already open/u);
    expect(sets()).toBe(proposed);
    // Rejected (2 of 3): no longer open, so the other client may be proposed.
    for (const member of [B, C]) await ownerVoteCmd(four, '0', voteArgv(['--member', member, '--reject', '--yes']), deps());
    await exitClientsAddCmd(four, exArgv(['--provider', other[0], '--aud', other[1], '--yes']), exDeps());
    expect(out.at(-1)).toMatch(/^Proposed #1:/u);
  });
});

const voteArgv = (a: string[]) => parseCli(a, { strings: ['member', 'args', 'approve-with'], multiple: ['retire-exit-client'], booleans: ['yes', 'reject'] });

describe('admin owner:vote and owner:call on set_exit_clients (D1069: a frozen list never retires a client by accident)', () => {
  const GOOGLE: [string, string] = base.watchdog!.pinnedExitClients![0]! as [string, string];
  const EMAIL: [string, string] = ['email', 'hana-home'];
  const PASSKEY: [string, string] = ['passkey', 'hana-home'];
  const LATE: [string, string] = ['google', 'late.apps.googleusercontent.com'];
  const exits = () => (chain.config as { exit_clients: unknown }).exit_clients;
  const waiting = () => (chain.config as { pending_exit_clients: { provider: string; aud: string }[] }).pending_exit_clients.map((w) => [w.provider, w.aud]);
  beforeEach(async () => {
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL], pending_exit_clients: [] };
    // Proposal #0, made when the list was [GOOGLE, EMAIL]: it freezes [GOOGLE, EMAIL, PASSKEY].
    await ownerCallCmd(daoOwned, 'set_exit_clients', voteArgv(['--args', JSON.stringify({ clients: [GOOGLE, EMAIL, PASSKEY] }), '--yes']), deps());
    out.length = 0;
  });

  it('approving a proposal whose list leaves out a client added since is refused; a rejection is not', async () => {
    // Another change put LATE on the list after #0 was made.
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL, LATE] };
    const before = chain.sent.length;
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--yes']), deps())).rejects.toThrow(/This set_exit_clients leaves out google late\.apps\.googleusercontent\.com, on chain now: that retires it for good \(D483\)/u);
    // The dry run is refused too: the voter sees it before signing anything.
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B]), deps())).rejects.toThrow(/leaves out google late/u);
    // A waiting client counts the same.
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL], pending_exit_clients: [{ provider: LATE[0], aud: LATE[1], effective_at_ms: NOW + 30_000 }] };
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--yes']), deps())).rejects.toThrow(/leaves out google late/u);
    expect(chain.sent.length).toBe(before);
    await ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--reject', '--yes']), deps());
    expect(out.join('\n')).toContain('VoteReject #0');
    expect(waiting()).toEqual([LATE]);
  });

  it('approving it while the list is unchanged executes it', async () => {
    // Two approvals (the proposer's own call does not vote): each is checked.
    for (const member of [B, C]) await ownerVoteCmd(daoOwned, '0', voteArgv(['--member', member, '--yes']), deps());
    expect(out.at(-1)).toBe('#0 approved and executed.');
    expect(exits()).toEqual([GOOGLE, EMAIL]);
    expect(waiting()).toEqual([PASSKEY]);
  });

  it('--retire-exit-client lets a vote drop exactly the named clients, and is refused for a client kept or not on chain', async () => {
    chain.config = { ...chain.config, exit_clients: [GOOGLE, EMAIL, LATE] };
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--retire-exit-client', 'google nope', '--yes']), deps())).rejects.toThrow('--retire-exit-client google nope is not an exit client on chain now');
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--retire-exit-client', `${EMAIL[0]} ${EMAIL[1]}`, '--yes']), deps())).rejects.toThrow('--retire-exit-client email hana-home: the call keeps it');
    await expect(ownerVoteCmd(daoOwned, '0', voteArgv(['--member', B, '--retire-exit-client', 'google', '--yes']), deps())).rejects.toThrow(/takes one quoted value/u);
    for (const member of [B, C]) await ownerVoteCmd(daoOwned, '0', voteArgv(['--member', member, '--retire-exit-client', `${LATE[0]} ${LATE[1]}`, '--yes']), deps());
    expect(out).toContain(`RETIRE ${LATE[0]} ${LATE[1]}: removed at once and for good (D483).`);
    expect(exits()).toEqual([GOOGLE, EMAIL]);
  });

  it('owner:call set_exit_clients is held to the same rule before it proposes', async () => {
    const before = chain.sent.length;
    await expect(ownerCallCmd(daoOwned, 'set_exit_clients', voteArgv(['--args', JSON.stringify({ clients: [GOOGLE] }), '--approve-with', B, '--yes']), deps())).rejects.toThrow(/leaves out email hana-home, on chain now/u);
    await expect(ownerCallCmd(daoOwned, 'set_exit_clients', voteArgv(['--args', '{"clients":"x"}', '--yes']), deps())).rejects.toThrow(/set_exit_clients needs \{"clients"/u);
    expect(chain.sent.length).toBe(before);
    // The playbook's emergency removal: the client named.
    await ownerCallCmd(daoOwned, 'set_exit_clients', voteArgv(['--args', JSON.stringify({ clients: [GOOGLE] }), '--retire-exit-client', 'email hana-home', '--approve-with', B, '--yes']), deps());
    expect(exits()).toEqual([GOOGLE]);
  });
});

describe('admin issuer:iss (moving an issuer URL, D404)', () => {
  const OLD_ISS = 'https://hana-id-email-issuer-sandbox-dev.tingtc.workers.dev/v1/email';
  const NEW_ISS = 'https://email.id-dev.hanawallet.io/v1/email';
  const issArgv = (a: string[]) => parseCli(a, { strings: ['add', 'remove', 'gas', 'member', 'approve-with'], booleans: ['yes'] });
  const moved: Manifest = { ...daoOwned, emailIssuer: { ...daoOwned.emailIssuer!, url: 'https://email.id-dev.hanawallet.io', iss: NEW_ISS } };
  beforeEach(() => {
    chain.issuersByProvider = { email: { iss_values: [OLD_ISS], kids: ['k1', 'k2'] }, google: { iss_values: ['https://accounts.google.com', 'accounts.google.com'], kids: ['g'] } };
  });

  it('adds the new iss beside the old one (the whole list in one set_issuer), keeping the keys; dry run first', async () => {
    await issuerIssCmd(moved, 'email', issArgv(['--add', NEW_ISS, '--approve-with', B]), deps());
    expect(out.join('\n')).toContain(`set_issuer({"provider":"email","iss_values":["${OLD_ISS}","${NEW_ISS}"]})`);
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    expect(chain.issuersByProvider.email!.iss_values).toEqual([OLD_ISS]);
    out = [];
    await issuerIssCmd(moved, 'email', issArgv(['--add', NEW_ISS, '--approve-with', B, '--yes']), deps());
    expect(chain.issuersByProvider.email).toEqual({ iss_values: [OLD_ISS, NEW_ISS], kids: ['k1', 'k2'] });
    expect(out.at(-1)).toBe(`Done: proposal #0 approved and executed; email iss "${OLD_ISS}", "${NEW_ISS}".`);
    out = [];
    await issuerIssCmd(moved, 'email', issArgv(['--add', NEW_ISS, '--yes']), deps());
    expect(out.at(-1)).toBe(`${NEW_ISS} is already an iss of email: nothing to do.`);
  });

  it('removes the old iss later; never the one the manifest signs with, the last one, or Google’s', async () => {
    chain.issuersByProvider.email!.iss_values = [OLD_ISS, NEW_ISS];
    await expect(issuerIssCmd(moved, 'email', issArgv(['--remove', NEW_ISS]), deps())).rejects.toThrow(/emailIssuer.iss: the deployed issuer signs with it/u);
    await issuerIssCmd(moved, 'email', issArgv(['--remove', OLD_ISS, '--approve-with', B, '--yes']), deps());
    expect(chain.issuersByProvider.email!.iss_values).toEqual([NEW_ISS]);
    await expect(issuerIssCmd(daoOwned, 'email', issArgv(['--remove', NEW_ISS]), deps())).rejects.toThrow(/only iss: an issuer needs at least one/u);
    await expect(issuerIssCmd(moved, 'email', issArgv(['--remove', OLD_ISS]), deps())).rejects.toThrow(/is not an iss of email/u);
    await expect(issuerIssCmd(moved, 'google', issArgv(['--remove', 'accounts.google.com']), deps())).rejects.toThrow(/Google's iss values/u);
  });

  it('refuses a 5th value, a malformed email iss, an unknown provider and a wrong flag set', async () => {
    chain.issuersByProvider.email!.iss_values = ['https://a.example/v1/email', 'https://b.example/v1/email', 'https://c.example/v1/email', 'https://d.example/v1/email'];
    await expect(issuerIssCmd(moved, 'email', issArgv(['--add', NEW_ISS]), deps())).rejects.toThrow(/already has 4 iss values/u);
    for (const bad of ['http://email.example/v1/email', 'https://email.example/v1/emails', 'https://email.example/v1/email/', 'not a url']) {
      await expect(issuerIssCmd(moved, 'email', issArgv(['--add', bad]), deps()), bad).rejects.toThrow(/https URL \+ \/v1\/email|no whitespace/u);
    }
    await expect(issuerIssCmd(moved, 'apple', issArgv(['--add', 'https://appleid.apple.com']), deps())).rejects.toThrow(/No issuer "apple"/u);
    await expect(issuerIssCmd(moved, 'email', issArgv([]), deps())).rejects.toThrow(/exactly one of --add/u);
    await expect(issuerIssCmd(moved, 'email', issArgv(['--add', NEW_ISS, '--remove', OLD_ISS]), deps())).rejects.toThrow(/exactly one of --add/u);
    expect(() => assertCommandPositionals('issuer:iss', [])).toThrow('issuer:iss takes exactly one <provider>');
  });
});

describe('admin owner:vote and owner:proposals', () => {
  it('lists proposals and approves one; the second approval executes it', async () => {
    await ownerCallCmd(daoOwned, 'unpause', argv(['--yes']), deps());
    out = [];
    await ownerProposalsCmd(daoOwned, argv([]), deps());
    expect(out.join('\n')).toContain(`#0 InProgress: ${base.signer}.unpause({})`);
    expect(out.join('\n')).toContain('approvals 0/2');
    await ownerVoteCmd(daoOwned, '0', argv(['--member', B]), deps());
    expect(out.at(-1)).toBe(OWNER_DRY_RUN_LINE);
    await ownerVoteCmd(daoOwned, '0', argv(['--member', B, '--yes']), deps());
    expect(out.at(-1)).toBe('#0 is InProgress.');
    await ownerVoteCmd(daoOwned, '0', argv(['--member', B, '--yes']), deps());
    expect(out.at(-1)).toBe(`${B} already approved #0.`);
    await ownerVoteCmd(daoOwned, '0', argv(['--member', C, '--yes']), deps());
    expect(out.at(-1)).toBe('#0 approved and executed.');
    await expect(ownerVoteCmd(daoOwned, '0', argv(['--member', A, '--yes']), deps())).rejects.toThrow('not open for votes');
    await expect(ownerVoteCmd(daoOwned, 'x', argv(['--member', A]), deps())).rejects.toThrow('takes a proposal id');
    out = [];
    await ownerProposalsCmd(daoOwned, argv(['--json']), deps());
    const json = JSON.parse(out.join('\n')) as { proposals: { status: string; calls: { method: string }[] }[] };
    expect(json.proposals[0]).toMatchObject({ status: 'Approved', calls: [{ method: 'unpause' }] });
  });
});

describe('admin governance:status (the batch C portal source)', () => {
  it('reports state and findings as JSON', async () => {
    chain.config = { ...chain.config, paused: true };
    chain.governance!.updater_keys = ['ed25519:tracked'];
    chain.accounts.get(base.signer)!.keys.push(fcEntry('ed25519:stray', base.signer, V1_UPDATER), fcEntry('ed25519:tracked', base.signer, UPDATER));
    chain.governance!.pending_upgrade = { code_hash: 'H', proposed_at_ms: NOW, executable_at_ms: NOW + 1 };
    chain.keyChanges = [{ id: 2, provider: 'google', kid: 'k', op: 'Add', n: 'n', e: 'AQAB', by: base.signer, proposed_at_ms: NOW - 10, executable_at_ms: NOW - 1 }];
    await ownerCallCmd(daoOwned, 'unpause', argv(['--yes']), deps());
    const s = await governanceStatus(daoOwned, deps());
    expect(s.contract.stateVersion).toBe(2);
    expect(s.council?.openProposals.map((p) => p.id)).toEqual([0]);
    expect(s.signerKeys.find((k) => k.publicKey === 'ed25519:tracked')?.tracked).toBe(true);
    // sandbox-dev may keep the signer full-access key (D86): not a finding there.
    expect(s.findings).toEqual([
      expect.stringContaining("function-call key the contract didn't install: ed25519:stray"),
      `${base.signer} is paused.`,
      expect.stringContaining('Upgrade H pending'),
      'No watchdog: every key change waits governance_delay_ms.',
      'Key change #2 (Add google/k) is due and not executed.',
    ]);
    // A watchdog that can't confirm yet doesn't count (the contract treats it as none for new key changes).
    chain.governance!.watchdogs = [{ account_id: 'w.testnet', confirm_from_ms: NOW + 60_000 }];
    expect((await governanceStatus(daoOwned, deps())).findings).toContain(
      `No watchdog may confirm yet (the first from ${new Date(NOW + 60_000).toISOString()}): every key change proposed until then waits governance_delay_ms.`,
    );
    chain.governance!.watchdogs = [{ account_id: 'w.testnet', confirm_from_ms: NOW }];
    expect((await governanceStatus(daoOwned, deps())).findings.join()).not.toContain('No watchdog');
    chain.governance!.watchdogs = [];
    const staging = await governanceStatus({ ...daoOwned, name: 'staging', allowSignerFullAccessKey: undefined }, deps());
    expect(staging.findings.join()).toContain('none allowed on staging, D86');
    // Delays below the non-dev floors (sandbox-dev's 2 min / 60 s on chain) are findings outside dev envs.
    expect(staging.findings.join()).toContain('On chain: issuer_key_delay_ms 120000 ms is below the security bound');
    expect(staging.findings.join()).toContain('On chain: governance_delay_ms 60000 ms is below 24 h');
    // A council DAO reshaped away from the manifest's 2-of-3 council is a finding.
    const shape = chain.daos.get(dao)!;
    shape.policy = { ...shape.policy, default_vote_policy: { ...shape.policy.default_vote_policy, threshold: [1, 3] } };
    expect((await governanceStatus(daoOwned, deps())).findings.join()).toContain(`The council DAO ${dao}: default_vote_policy is`);
    out = [];
    await governanceStatusCmd(daoOwned, argv(['--json']), deps());
    expect(JSON.parse(out.join('\n'))).toMatchObject({ env: 'sandbox-dev', owner: { account: dao, kind: 'sputnik' } });
    out = [];
    await governanceStatusCmd(daoOwned, argv([]), deps());
    expect(out.join('\n')).toContain('Findings:');
  });

  it('flags google keys Google does not publish: active (the attack) and pending', async () => {
    published = ['real'];
    chain.issuer = { iss_values: ['https://accounts.google.com'], kids: ['real', 'forged'] };
    chain.keyChanges = [{ id: 4, provider: 'google', kid: 'forged2', op: 'Add', n: 'n', e: 'AQAB', by: base.signer, proposed_at_ms: NOW, executable_at_ms: NOW + 120_000 }];
    const findings = (await governanceStatus(daoOwned, deps())).findings.join('\n');
    expect(findings).toContain("Active google key forged is not in Google's JWKS");
    expect(findings).toContain("Key change #4 adds google/forged2, which Google doesn't publish");
    expect(findings).not.toContain('key real');
  });

  it('reports an unreadable JWKS instead of skipping the check', async () => {
    chain.issuer = { iss_values: ['https://accounts.google.com'], kids: ['real'] };
    const s = await governanceStatus(daoOwned, { ...deps(), fetchJwks: async () => { throw new Error('GET jwks: HTTP 503'); } });
    expect(s.findings).toContain("Couldn't read Google's JWKS to check the google keys: GET jwks: HTTP 503.");
  });

  it('flags a v1 contract and a missing DAO', async () => {
    chain.governance = null;
    chain.daos.delete(dao);
    chain.accounts.delete(dao);
    const s = await governanceStatus(base, deps());
    expect(s.contract.stateVersion).toBe(1);
    expect(s.findings.join()).toContain('v1 (pre-governance)');
    expect(s.findings.join()).toContain(`The council DAO ${dao} does not exist yet`);
  });
});

describe('owner:call set_issuer_key for email: only a pinned, published, thumbprint-named key (batch 6 review M3)', () => {
  const key = () => {
    const jwk = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 }).publicKey.export({ format: 'jwk' }) as { n: string; e: string };
    return { kty: 'RSA' as const, n: jwk.n, e: jwk.e, kid: rsaJwkThumbprint(jwk), use: 'sig' as const, alg: 'RS256' as const };
  };
  const pub = key();
  const other = key();
  const base = loadEnv('sandbox-dev');
  const m = {
    ...base,
    emailIssuer: { publicKeys: [pub] },
    watchdog: { ...base.watchdog, pinnedIssuerKeys: { email: { required: 1, signers: { hana: [pub.kid] } } } },
  } as unknown as Manifest;
  const args = (k: { kid: string; n: string; e: string }, signer = 'hana'): Record<string, unknown> => ({ provider: 'email', kid: k.kid, n: k.n, e: k.e, signer });

  it('accepts the pinned published key; refuses unpinned, unpublished, misnamed or unsigned ones; ignores other calls', () => {
    expect(emailKeyProblem(m, 'set_issuer_key', args(pub))).toBeNull();
    expect(emailKeyProblem(m, 'set_issuer_key', args(pub, 'cosign'))).toContain('not pinned for signer cosign');
    expect(emailKeyProblem(m, 'set_issuer_key', args(other))).toContain('not pinned');
    const pinnedOther = { ...m, watchdog: { ...m.watchdog, pinnedIssuerKeys: { email: { required: 1, signers: { hana: [pub.kid, other.kid] } } } } } as unknown as Manifest;
    expect(emailKeyProblem(pinnedOther, 'set_issuer_key', args(other))).toContain('not in emailIssuer.publicKeys');
    expect(emailKeyProblem(pinnedOther, 'set_issuer_key', { ...args(other), kid: pub.kid })).toContain('thumbprint');
    const { signer: _s, ...unsigned } = args(pub);
    expect(emailKeyProblem(m, 'set_issuer_key', unsigned)).toContain('signer');
    const { pinnedIssuerKeys: _pins, ...unpinned } = base.watchdog!;
    expect(emailKeyProblem({ ...m, watchdog: unpinned } as Manifest, 'set_issuer_key', args(pub))).toContain('no watchdog.pinnedIssuerKeys.email');
    expect(emailKeyProblem(m, 'set_issuer_key', { ...args(other), provider: 'google' })).toBeNull();
    expect(emailKeyProblem(m, 'mark_self_issued', { provider: 'email' })).toBeNull();
  });
});
