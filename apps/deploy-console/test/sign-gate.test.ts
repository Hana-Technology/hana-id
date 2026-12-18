// The console's own sandbox gate for Propose, Approve and Execute: a mainnet manifest, a stage-like testnet one and a
// renamed one are each refused before the step starts, so before any key path is touched (no step, no read, no send).
import { readFileSync } from 'node:fs';
import { manifestPath } from '@hana-id/env';
import type { UpgradeRpc } from '@hana-id/scripts/lib/contract-upgrade.ts';
import { jsonCall, type TxPlan } from '@hana-id/scripts/lib/tx-plan.ts';
import { describe, expect, it } from 'vitest';
import { type SignKind, runSigningStep } from '../src/contract-run.ts';
import { deployController } from '../src/deploy.ts';
import { SANDBOX_ONLY, SIGN_OFF, chainGate, committedProblem, isTestnetAccount, signGate, txGate } from '../src/sign-gate.ts';
import { tempDir } from './temp.ts';

const ENV = 'sandbox-dev';
const MANIFEST = readFileSync(manifestPath(ENV), 'utf8');
const base = JSON.parse(MANIFEST) as Record<string, unknown> & { council: { dao: string; members: string[] } };
const A = base.council.members[0]!;
const variant = (f: (m: Record<string, unknown>) => void): string => {
  const m = structuredClone(base) as Record<string, unknown>;
  f(m);
  return JSON.stringify(m, null, 2);
};

/** Each manifest the gate refuses: [what, the env it is read as, its text]. */
const REFUSED: [string, string, string][] = [
  ['a mainnet manifest', ENV, variant((m) => (m.network = 'mainnet'))],
  ['a mainnet manifest under a sandbox name', 'sandbox-main', variant((m) => ((m.network = 'mainnet'), (m.name = 'sandbox-main')))],
  ['a stage-like testnet manifest', 'stage', variant((m) => (m.name = 'stage'))],
  ['a stage-like manifest renamed sandbox-x (owned by an account, not its council)', 'sandbox-x', variant((m) => ((m.name = 'sandbox-x'), (m.ownerKind = 'account'), (m.owner = 'hana-id-owner-x.testnet')))],
  ['a renamed manifest (the file sandbox-x names itself sandbox-dev)', 'sandbox-x', MANIFEST],
  ['a manifest that names a mainnet account', ENV, variant((m) => ((m as { council: { members: string[] } }).council.members[2] = 'hana-id-council-c.near'))],
  ['a manifest without a second provider', ENV, variant((m) => delete m.rpcFallback)],
  ['no manifest', ENV, ''],
];

describe('signGate: the env and its manifest', () => {
  it('passes sandbox-dev as it is checked in', () => {
    const got = signGate(ENV, () => MANIFEST);
    expect('m' in got && got.m.name).toBe(ENV);
  });

  it.each(REFUSED)('refuses %s', (_what, env, text) => {
    expect(signGate(env, () => (text === '' ? null : text))).toEqual({ why: expect.any(String) });
  });

  it('a manifest without a second provider, or with the same one twice: refused by the console\'s own check', () => {
    expect(signGate(ENV, () => variant((m) => delete m.rpcFallback))).toEqual({ why: `envs/${ENV}.json has no rpcFallback (a second NEAR provider)` });
    // The same provider twice: the schema refuses it already (the console checks it again after the schema).
    expect(signGate(ENV, () => variant((m) => (m.rpcFallback = m.rpc)))).toHaveProperty('why');
  });

  it('the manifest must be the committed one (HEAD\'s)', () => {
    expect(committedProblem(ENV, MANIFEST, () => MANIFEST)).toBeNull();
    expect(committedProblem(ENV, MANIFEST, () => `${MANIFEST} `)).toBe(`envs/${ENV}.json has changes not committed (git diff envs/${ENV}.json): signing uses the committed manifest only`);
    expect(committedProblem(ENV, MANIFEST, () => null)).toMatch(/is not committed/u);
    // The checked-in file, as git has it at HEAD.
    expect(committedProblem(ENV, MANIFEST)).toBeNull();
  });

  it('refuses an env name that is not sandbox*, before reading anything', () => {
    for (const env of ['stage', 'prod', 'local', 'local-dev', 'mainnet', 'sandbox_dev', 'Sandbox-dev', 'xsandbox', 'sandbox-', '']) {
      let read = false;
      expect(signGate(env, () => ((read = true), MANIFEST)), env).toEqual({ why: expect.any(String) });
      expect(read, env).toBe(false);
    }
  });

  it('isTestnetAccount: named .testnet accounts only', () => {
    for (const a of ['hana-id-council-a-dev1.testnet', 'a.b.testnet', 'x_y.testnet']) expect(isTestnetAccount(a), a).toBe(true);
    for (const a of ['testnet', 'a.near', 'a.testnet.near', 'A.testnet', '.testnet', 'a..testnet', `${'a'.repeat(60)}.testnet`, 'a'.repeat(64), 1]) expect(isTestnetAccount(a), String(a)).toBe(false);
  });
});

describe('chainGate: each provider says testnet', () => {
  it('passes testnet, refuses another chain or one that can\'t be read', async () => {
    expect(await chainGate([{ url: 'a', chainId: async () => 'testnet' }, { url: 'b', chainId: async () => 'testnet' }])).toBeNull();
    expect(await chainGate([{ url: 'a', chainId: async () => 'testnet' }, { url: 'b', chainId: async () => 'mainnet' }])).toMatch(/b says it is "mainnet", not testnet/u);
    expect(await chainGate([{ url: 'a', chainId: async () => Promise.reject(new Error('down')) }])).toMatch(/could not read a's chain id/u);
  });
});

describe('txGate: the transaction itself', () => {
  const got = signGate(ENV, () => MANIFEST);
  if (!('m' in got)) throw new Error('sandbox-dev should pass');
  const m = got.m;
  const PK = 'ed25519:6E8sCci9badyRkXb3JoRpBj5p8C6Tw41ELDZoiihKEtp';
  const vote = (o: Partial<TxPlan> = {}, args: unknown = { id: 3, action: 'VoteApprove' }, deposit = 0n): TxPlan => ({ signer: A, publicKey: PK, receiver: m.council!.dao, actions: [jsonCall('act_proposal', args, 200_000_000_000_000n, deposit)], ...o });
  const inner = Buffer.from(JSON.stringify({ code_hash: 'x', receiver: 'evil.near' })).toString('base64');

  it('passes a council vote, a proposal and an execute as the steps make them', () => {
    expect(txGate('approve', m, vote())).toBeNull();
    const proposal = { proposal: { description: 'x', kind: { FunctionCall: { receiver_id: m.signer, actions: [{ method_name: 'propose_upgrade', args: Buffer.from('{"code_hash":"abc"}').toString('base64'), deposit: '0', gas: '100000000000000' }] } } } };
    expect(txGate('propose', m, { signer: A, publicKey: PK, receiver: m.council!.dao, actions: [jsonCall('add_proposal', proposal, 200_000_000_000_000n, 10n ** 23n)] })).toBeNull();
    expect(txGate('execute', m, { signer: m.relayer, publicKey: PK, receiver: m.signer, actions: [{ method: 'execute_upgrade', argsCodeHash: 'abc', gas: '300000000000000', deposit: '0' }] })).toBeNull();
  });

  it.each([
    ['a signer that is not a council member', vote({ signer: 'someone.testnet' }), /signer someone\.testnet is not a council member/u],
    ['a mainnet signer', vote({ signer: 'a.near' }), /signer a\.near/u],
    ['another receiver', vote({ receiver: m.signer }), /goes to/u],
    ['a mainnet receiver', vote({ receiver: 'dao.sputnik-dao.near' }), /goes to/u],
    ['no public key', vote({ publicKey: '' }), /no public key/u],
    ['two actions', { ...vote(), actions: [...vote().actions, ...vote().actions] }, /2 actions, not one/u],
    ['another method', { ...vote(), actions: [jsonCall('add_proposal', {}, 1n, 0n)] }, /calls add_proposal, not act_proposal/u],
    ['a deposit on a vote', vote({}, undefined, 1n), /deposit of 1 yocto/u],
    ['a mainnet account in the arguments', vote({}, { id: 3, action: 'VoteApprove', memo: 'evil.near' }), /name evil\.near/u],
    ['a mainnet account inside base64 arguments', vote({}, { id: 3, args: inner }), /name evil\.near/u],
  ])('refuses %s', (_what, tx, why) => {
    expect(txGate('approve', m, tx as TxPlan)).toMatch(why);
  });

  it('Propose: the deposit must be the pinned bond', () => {
    const add = (deposit: bigint): TxPlan => ({ signer: A, publicKey: PK, receiver: m.council!.dao, actions: [jsonCall('add_proposal', { proposal: { description: 'x', kind: 'Vote' } }, 1n, deposit)] });
    expect(txGate('propose', m, add(10n ** 23n))).toBeNull();
    expect(txGate('propose', m, add(10n ** 24n))).toMatch(/not the council's bond of 100000000000000000000000/u);
    expect(txGate('propose', m, add(0n))).toMatch(/not the council's bond/u);
    expect(txGate('propose', m, add(5n), { bond: '5' })).toBeNull();
  });

  it('Execute: signed by the relayer, to the signer; a council member\'s or a JSON call is refused', () => {
    const exec = (o: Partial<TxPlan>): TxPlan => ({ signer: m.relayer, publicKey: PK, receiver: m.signer, actions: [{ method: 'execute_upgrade', argsCodeHash: 'abc', gas: '1', deposit: '0' }], ...o });
    expect(txGate('execute', m, exec({ signer: A }))).toMatch(/is not the relayer/u);
    expect(txGate('execute', m, exec({ receiver: m.council!.dao }))).toMatch(/goes to/u);
    expect(txGate('approve', m, exec({ signer: A, receiver: m.council!.dao, actions: [{ method: 'act_proposal', argsCodeHash: 'abc', gas: '1', deposit: '0' }] }))).toMatch(/takes code/u);
  });
});

describe('a refused manifest: the step never starts, so no key path is touched', () => {
  const KINDS: [SignKind, { member?: string; proposal?: number }][] = [
    ['contract-propose', { member: A }],
    ['contract-approve', { member: A, proposal: 0 }],
    ['contract-execute', {}],
  ];

  it.each(REFUSED.flatMap(([what, env, text]) => KINDS.map(([kind, input]) => [`${kind} on ${what}`, kind, input, env, text] as const)))('%s', async (_what, kind, input, env, text) => {
    const stepCalls: string[] = [];
    const reads: string[] = [];
    const lines: string[] = [];
    const spy = (name: string) => async () => (stepCalls.push(name), 0);
    const rpc = (url: string): UpgradeRpc =>
      new Proxy({} as UpgradeRpc, {
        get: (_t, k) => () => {
          reads.push(`${url} ${String(k)}`);
          return Promise.resolve('testnet');
        },
      });
    const out = await runSigningStep(kind, env, input, { log: (l) => lines.push(l), onEvent: () => undefined, ask: async () => '', onPlan: () => undefined }, {
      readManifestText: () => (text === '' ? null : text),
      propose: spy('propose'),
      approve: spy('approve'),
      execute: spy('execute'),
      // Where keys would be: never reached.
      extra: { rpc, secretsRoot: '/nonexistent/secrets', home: '/nonexistent/home' },
    });
    expect(out).toEqual({ exit: 1, send: 'not-sent', check: null });
    expect(stepCalls).toEqual([]);
    expect(reads).toEqual([]);
    expect(lines[0]).toMatch(/^REFUSED: Sandbox envs only\. /u);
  });

  it('a provider that is not testnet: refused after reading chain ids only, before the step', async () => {
    const stepCalls: string[] = [];
    const reads: string[] = [];
    const rpc = (url: string) => ({ chainId: async () => (reads.push(url), url.includes('drpc') ? 'mainnet' : 'testnet') }) as unknown as UpgradeRpc;
    const lines: string[] = [];
    const out = await runSigningStep('contract-execute', ENV, {}, { log: (l) => lines.push(l), onEvent: () => undefined, ask: async () => '', onPlan: () => undefined }, {
      readManifestText: () => MANIFEST,
      execute: async () => (stepCalls.push('execute'), 0),
      extra: { rpc },
    });
    expect(out.send).toBe('not-sent');
    expect(stepCalls).toEqual([]);
    expect(lines[0]).toMatch(/Sandbox envs only\. .*says it is "mainnet"/u);
  });

  it('the controller refuses the press itself, with the design\'s line, and runs no step', () => {
    for (const [what, env, text] of REFUSED) {
      const ran: string[] = [];
      const c = deployController({
        sign: true,
        envs: () => [env],
        runningElsewhere: () => false,
        next: () => ({ resume: null, checks: false }),
        lockDir: () => tempDir(),
        echo: () => undefined,
        signRun: async (kind) => (ran.push(kind), { exit: 0, send: 'sent', check: null }),
        signDeps: { readManifestText: () => (text === '' ? null : text) },
      });
      for (const [kind, input] of KINDS) {
        const body = { env, ...(kind === 'contract-execute' ? {} : { member: input.member }), ...(kind === 'contract-approve' ? { proposal: 0 } : {}) };
        expect(c.startSigning(kind, body, c.state(env).token), `${what} ${kind}`).toEqual({ ok: false, status: 409, why: SANDBOX_ONLY });
      }
      expect(ran, what).toEqual([]);
    }
  });

  it('without --sign every press is refused before the env is even looked at', () => {
    let read = 0;
    const ran: string[] = [];
    const c = deployController({
      envs: () => [ENV],
      runningElsewhere: () => false,
      next: () => ({ resume: null, checks: false }),
      lockDir: () => tempDir(),
      echo: () => undefined,
      signRun: async (kind) => (ran.push(kind), { exit: 0, send: 'sent', check: null }),
      signDeps: { readManifestText: () => (read++, MANIFEST) },
    });
    for (const [kind, input] of KINDS) expect(c.startSigning(kind, { env: ENV, ...input }, c.state(ENV).token)).toEqual({ ok: false, status: 409, why: SIGN_OFF });
    expect(read).toBe(0);
    expect(ran).toEqual([]);
    expect(c.state(ENV).sign).toBe(false);
  });
});
