// admin scope:add-passkey-client (D1069, the passkey go-live checklist's gap G2): the read-only checks (testnet, not
// paused, the auth origin's passkey address in force), the dry run's exact arguments, the --yes flow against a fake
// chain with the contract's state rules, and the refusals. No secret key is ever printed.
import { beforeEach, describe, expect, it } from 'vitest';
import { type Manifest, loadEnv } from '@hana-id/env';
import type { Action } from '@near-js/transactions';
import type { KeyPair } from '@near-js/crypto';
import { EXECUTE_GAS, PROPOSE_DEPOSIT, type ScopeView } from '../lib/admin-email-client.ts';
import { PASSKEY_CLIENT_DRY_RUN_LINE, PASSKEY_PROPOSE_GAS, authPasskeyPair, passkeyClient, scopeAddPasskeyClient } from '../lib/admin-passkey-client.ts';
import { parseCli } from '../lib/cli.ts';
import { TGAS, type TxSigner } from '../lib/near.ts';
import { fullEntry, keychainKey, secretFragments, tempRoots } from './sim-fixtures.ts';
import { d1Of, newHotDb, seedHotApp } from './hot-db.ts';

const sandbox = loadEnv('sandbox-dev');
const OWNER = 'hana-id-admin-dev1.testnet';
const NOW = 1_800_000_000_000;
const RP = new URL(sandbox.authOrigin!).hostname;
const ORIGIN = new URL(sandbox.authOrigin!).origin;
/** sandbox-dev as the switch-on branch makes it: with the passkey block (docs/operations.md "Switching passkeys on"). */
const base: Manifest = { ...sandbox, passkey: { rpId: RP } };

interface Sent {
  signer: string;
  receiver: string;
  method: string;
  args: Record<string, unknown>;
  gas: bigint;
  deposit: bigint;
}

/** A fake testnet with the views the command reads and the two calls it sends (the contract's rules it relies on). */
class FakeChain {
  chainId = 'testnet';
  now = NOW;
  config: Record<string, unknown> | null = { paused: false, change_delay_ms: 60_000 };
  passkeyConfig: unknown = { origins: [[RP, ORIGIN]], pending_origins: [] };
  scopes = new Map<string, ScopeView>();
  accessKeys = new Map<string, ReturnType<typeof fullEntry>[]>();
  sent: Sent[] = [];
  lagMs = 0;
  reads = 0;

  rpc() {
    return {
      chainId: async () => this.chainId,
      accessKeys: async (id: string) => structuredClone(this.accessKeys.get(id) ?? []),
      view: async <T,>(account: string, method: string, args: Record<string, unknown> = {}): Promise<T> => {
        this.reads++;
        if (account !== base.signer || !this.config) throw new Error('CodeDoesNotExist');
        const v = (() => {
          switch (method) {
            case 'get_config':
              return this.config;
            case 'get_passkey_config':
              if (this.passkeyConfig === undefined) throw new Error('MethodNotFound');
              return this.passkeyConfig;
            case 'get_scope':
              return this.scopes.get(String(args.scope_id)) ?? null;
            default:
              throw new Error('MethodNotFound');
          }
        })();
        return structuredClone(v) as T;
      },
      sendTx: async (signer: TxSigner, receiver: string, actions: Action[]) => {
        const fc = actions[0]!.functionCall!;
        const args = JSON.parse(Buffer.from(fc.args).toString('utf8')) as Record<string, unknown>;
        this.sent.push({ signer: signer.accountId, receiver, method: fc.methodName, args, gas: fc.gas, deposit: fc.deposit });
        const scope = this.scopes.get(String(args.scope_id))!;
        if (fc.methodName === 'propose_change') {
          // The contract's passkey rules: no client proof, a passkey domain in force, the shape passkey:<scope>.
          if (args.client_proof !== null) throw new Error('Transaction x failed: A passkey client takes no client_proof');
          const add = (args.change as { AddClient: { provider: string; aud: string } }).AddClient;
          if (add.aud !== `passkey:${String(args.scope_id)}`) throw new Error('Transaction x failed: A passkey client must be passkey and its scope');
          const id = scope.action_nonce;
          scope.pending.push({ id, change: args.change, unlock_at_ms: this.now + Number(this.config!.change_delay_ms) });
          scope.action_nonce++;
          return { hash: 'PROPOSE', value: id };
        }
        if (fc.methodName === 'execute_change') {
          const i = scope.pending.findIndex((p) => p.id === args.change_id);
          if (i < 0) throw new Error('Transaction x failed: No such change');
          if (this.now - this.lagMs < scope.pending[i]!.unlock_at_ms) throw new Error('Transaction x failed: Change is still timelocked');
          const [p] = scope.pending.splice(i, 1);
          const add = (p!.change as { AddClient: { provider: string; aud: string } }).AddClient;
          scope.clients.push([add.provider, add.aud]);
          scope.action_nonce++;
          return { hash: 'EXECUTE', value: null };
        }
        throw new Error(`unexpected ${fc.methodName}`);
      },
    };
  }
}

const argv = (a: string[]) => parseCli(a, { strings: ['scope', 'reason'], booleans: ['yes', 'allow-demo-scope'] });

describe('authPasskeyPair', () => {
  it("is the auth origin's host and the auth origin; the manifest's passkey.rpId when the block is there", () => {
    expect(authPasskeyPair(sandbox)).toEqual({ rpId: RP, origin: ORIGIN });
    expect(RP).toBe('hana-id-auth-sandbox-dev.tingtc.workers.dev');
    expect(authPasskeyPair({ ...base, passkey: { rpId: RP } })).toEqual({ rpId: RP, origin: ORIGIN });
    expect(authPasskeyPair({ ...sandbox, authOrigin: `${ORIGIN}/` })).toEqual({ rpId: RP, origin: ORIGIN });
    expect(() => authPasskeyPair({ ...sandbox, authOrigin: undefined })).toThrow(/no authOrigin/u);
  });
});

describe('scope:add-passkey-client', () => {
  let roots: ReturnType<typeof tempRoots>;
  let chain: FakeChain;
  let owner: KeyPair;
  let out: string[];
  let sleeps: number[];

  beforeEach(() => {
    roots = tempRoots();
    chain = new FakeChain();
    owner = keychainKey(roots.home, OWNER);
    chain.accessKeys.set(OWNER, [fullEntry(owner)]);
    chain.scopes.set('s7', { id: 's7', owners: [{ Near: { account_id: OWNER } }], clients: [['google', 'app.apps.googleusercontent.com']], allow_shared: true, pending: [], action_nonce: 5 });
    out = [];
    sleeps = [];
  });

  const deps = () => ({
    rpc: chain.rpc(),
    log: (l: string) => out.push(l),
    home: roots.home,
    now: () => chain.now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      chain.now += ms;
    },
  });
  const run = (a: string[], m: Manifest = base) => scopeAddPasskeyClient(m, argv(a), deps());
  const noSecrets = () => {
    const text = out.join('\n');
    for (const f of secretFragments([owner])) expect(text).not.toContain(f);
  };

  it('dry run: reads only, prints the exact call arguments, sends nothing', async () => {
    await run(['--scope', 's7']);
    expect(chain.sent).toEqual([]);
    const text = out.join('\n');
    expect(text).toContain(`scope:add-passkey-client on sandbox-dev: scope s7 on ${base.signer}, client ["passkey","passkey:s7"]`);
    expect(text).toContain(`owner ${OWNER} (Owner::Near; full-access key ${owner.getPublicKey().toString()}`);
    expect(text).toContain(`passkey address in force: ${RP} ${ORIGIN} (get_passkey_config)`);
    expect(text).toContain(
      `propose_change({"scope_id":"s7","auth":"Near","change":{"AddClient":{"provider":"passkey","aud":"passkey:s7"}},"client_proof":null}) on ${base.signer}, signed by ${OWNER}, deposit 0.01 NEAR (10000000000000000000000 yoctoNEAR), 100 Tgas`,
    );
    expect(text).toContain(`execute_change({"scope_id":"s7","change_id":5}) signed by ${OWNER}, 50 Tgas, no deposit`);
    expect(text).toContain('check get_scope lists ["passkey","passkey:s7"]');
    expect(out.at(-1)).toBe(PASSKEY_CLIENT_DRY_RUN_LINE);
    noSecrets();
  });

  it('--yes: proposes with no client proof, waits the timelock, executes and confirms', async () => {
    await run(['--scope', 's7', '--yes']);
    expect(chain.sent.map((s) => [s.signer, s.receiver, s.method])).toEqual([
      [OWNER, base.signer, 'propose_change'],
      [OWNER, base.signer, 'execute_change'],
    ]);
    const [propose, execute] = chain.sent as [Sent, Sent];
    expect(propose.args).toEqual({ scope_id: 's7', auth: 'Near', change: { AddClient: { provider: 'passkey', aud: 'passkey:s7' } }, client_proof: null });
    expect(propose.deposit).toBe(PROPOSE_DEPOSIT);
    expect(propose.gas).toBe(PASSKEY_PROPOSE_GAS);
    expect(PASSKEY_PROPOSE_GAS).toBe(100n * TGAS);
    expect(execute).toMatchObject({ args: { scope_id: 's7', change_id: 5 }, gas: EXECUTE_GAS, deposit: 0n });
    expect(sleeps).toEqual([63_000]);
    expect(chain.scopes.get('s7')!.clients).toContainEqual(passkeyClient('s7'));
    expect(out.at(-1)).toMatch(/^Done: get_scope\(s7\) lists \["passkey","passkey:s7"\]/u);
    noSecrets();
  });

  it('--allow-demo-scope on a demo scope: printed, recorded in app_changes before the first send, then the usual flow (D1069)', async () => {
    const db = newHotDb();
    seedHotApp(db, { id: 'app_demo', key: 'pk_test_demo', scope: 's2' });
    chain.scopes.set('s2', { id: 's2', owners: [{ Near: { account_id: OWNER } }], clients: [['google', 'demo.apps.googleusercontent.com']], allow_shared: true, pending: [], action_nonce: 9 });
    const d1 = d1Of(db);
    const order: string[] = [];
    const d = { ...deps(), d1: (st: string) => (order.push(`d1:${st.slice(0, 6)}`), d1(st)), actor: { id: 'cli:tester' }, newRequestId: () => 'req_demo_1' };
    const ledger = () => db.prepare("SELECT org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id FROM app_changes WHERE kind = 'passkey.demo_scope_override'").all();
    const a = ['--scope', 's2', '--allow-demo-scope', '--reason', 'demo passkey drill'];
    // The dry run prints the override and records nothing.
    await scopeAddPasskeyClient(base, argv(a), d);
    expect(out).toContain("DEMO SCOPE OVERRIDE (--allow-demo-scope): scope:add-passkey-client on s2, the public demo's scope; reason: demo passkey drill. Recorded in app_changes.");
    expect(ledger()).toEqual([]);
    expect(chain.sent).toEqual([]);
    await scopeAddPasskeyClient(base, argv([...a, '--yes']), { ...d, rpc: { ...d.rpc, sendTx: async (...x: Parameters<typeof d.rpc.sendTx>) => (order.push('send'), d.rpc.sendTx(...x)) } });
    expect(order.slice(0, 3)).toEqual(['d1:INSERT', 'd1:SELECT', 'send']);
    expect(ledger()).toEqual([
      {
        org_id: 'org_legacy',
        app_id: null,
        scope_id: 's2',
        kind: 'passkey.demo_scope_override',
        detail_json: JSON.stringify({ command: 'scope:add-passkey-client', client: ['passkey', 'passkey:s2'], reason: 'demo passkey drill', demoScopeOverride: true }),
        actor_kind: 'hana',
        actor_id: 'cli:tester',
        request_id: 'req_demo_1',
      },
    ]);
    expect(out).toContain('Recorded the override in app_changes (passkey.demo_scope_override, request req_demo_1).');
    expect(chain.scopes.get('s2')!.clients).toContainEqual(passkeyClient('s2'));
  });

  it('--allow-demo-scope whose record cannot be written sends nothing (D1069)', async () => {
    chain.scopes.set('s2', { id: 's2', owners: [{ Near: { account_id: OWNER } }], clients: [], allow_shared: true, pending: [], action_nonce: 1 });
    // No scopes row for s2 in this D1: the INSERT writes nothing, the read-back says so.
    const d1 = d1Of(newHotDb());
    await expect(scopeAddPasskeyClient(base, argv(['--scope', 's2', '--allow-demo-scope', '--reason', 'x', '--yes']), { ...deps(), d1 })).rejects.toThrow(/could not be recorded .*nothing sent/u);
    expect(chain.sent).toEqual([]);
  });

  it('retries an execute_change the block clock still sees as timelocked', async () => {
    chain.lagMs = 6_000;
    await run(['--scope', 's7', '--yes']);
    expect(chain.sent.map((s) => s.method)).toEqual(['propose_change', 'execute_change', 'execute_change']);
    expect(sleeps).toEqual([63_000, 5_000]);
  });

  it('leaves a change that unlocks in more than 10 minutes pending; a re-run executes it without proposing again', async () => {
    chain.config = { paused: false, change_delay_ms: 3_600_000 };
    await run(['--scope', 's7', '--yes']);
    expect(chain.sent.map((s) => s.method)).toEqual(['propose_change']);
    expect(out.at(-1)).toMatch(/more than 10 min away: not waiting/u);
    out = [];
    await run(['--scope', 's7']);
    expect(out.join('\n')).toContain('already pending as change #5');
    expect(out.join('\n')).toContain('execute_change({"scope_id":"s7","change_id":5}) once due');
    expect(out.at(-1)).toBe(PASSKEY_CLIENT_DRY_RUN_LINE);
    chain.now += 3_600_000;
    await run(['--scope', 's7', '--yes']);
    expect(chain.sent.map((s) => s.method)).toEqual(['propose_change', 'execute_change']);
    expect(chain.scopes.get('s7')!.clients).toContainEqual(passkeyClient('s7'));
  });

  describe('refuses, sending nothing', () => {
    const refuses = async (re: RegExp, a: string[] = ['--scope', 's7', '--yes'], m: Manifest = base) => {
      await expect(run(a, m)).rejects.toThrow(re);
      expect(chain.sent).toEqual([]);
    };

    it('a manifest that is not testnet, before reading anything', async () => {
      await refuses(/testnet envs only/u, ['--scope', 's7', '--yes'], { ...base, network: 'mainnet' as 'testnet' });
      expect(chain.reads).toBe(0);
    });

    it('not a dev env, or no passkey block in the manifest, before reading anything (D1069)', async () => {
      await refuses(/dev envs only \(local\*, sandbox\*\): staging is not one/u, ['--scope', 's7', '--yes'], { ...base, name: 'staging' });
      // sandbox-dev's manifest has the block since D1068: the refusal is for one without it.
      const { passkey: _block, ...noBlock } = sandbox;
      await refuses(/envs\/sandbox-dev\.json has no passkey block: passkeys are off/u, ['--scope', 's7', '--yes'], noBlock);
      expect(chain.reads).toBe(0);
    });

    it("the public demo's scope (the manifest's demoScopes) without --allow-demo-scope, before reading anything (D1069)", async () => {
      expect(sandbox.demoScopes).toEqual(['s2']);
      await refuses(/s2 is the public demo's scope \(envs\/sandbox-dev\.json demoScopes\): the demo keeps Google and email only .*--allow-demo-scope/u, ['--scope', 's2', '--yes']);
      expect(chain.reads).toBe(0);
      // The flag needs a reason, and somewhere to record it: still before any read.
      await refuses(/--reason "<why>" is required/u, ['--scope', 's2', '--allow-demo-scope']);
      await refuses(/--allow-demo-scope needs the API D1 to record the override/u, ['--scope', 's2', '--allow-demo-scope', '--reason', 'drill']);
      expect(chain.reads).toBe(0);
      // A scope not listed is not the demo's.
      await refuses(/No scope s2/u, ['--scope', 's2'], { ...base, demoScopes: undefined });
    });

    it('a missing or malformed --scope, an unknown scope', async () => {
      // (A demo scope with the override goes on to the chain like any other: here no such scope on the fake.)
      await expect(scopeAddPasskeyClient(base, argv(['--scope', 's2', '--allow-demo-scope', '--reason', 'drill']), { ...deps(), d1: () => [] })).rejects.toThrow(/No scope s2/u);
      await refuses(/--scope is required/u, ['--yes']);
      await refuses(/--scope must be a scope id/u, ['--scope', 'S7#x']);
      await refuses(/No scope s9/u, ['--scope', 's9']);
    });

    it('an RPC that is not testnet, a paused contract', async () => {
      chain.chainId = 'mainnet';
      await refuses(/is not a testnet RPC/u);
      chain.chainId = 'testnet';
      chain.config = { paused: true, change_delay_ms: 60_000 };
      await refuses(/is paused/u);
    });

    it("the auth origin's passkey address not in force: none, only another, only waiting, or no v6 view", async () => {
      chain.passkeyConfig = { origins: [], pending_origins: [] };
      await refuses(new RegExp(`"${RP} ${ORIGIN}" is not in force.*passkey:origins --add "${RP} ${ORIGIN}"`, 'u'));
      chain.passkeyConfig = { origins: [['localhost', 'http://localhost:5173']], pending_origins: [] };
      await refuses(/is not in force/u);
      chain.passkeyConfig = { origins: [[RP, 'https://other.example']], pending_origins: [] };
      await refuses(/is not in force/u);
      chain.passkeyConfig = { origins: [], pending_origins: [{ rp_id: RP, origin: ORIGIN, effective_at_ms: NOW + 30_000 }] };
      await refuses(new RegExp(`is waiting on .* until ${new Date(NOW + 30_000).toISOString()}, not in force yet`, 'u'));
      chain.passkeyConfig = undefined;
      await refuses(/layout v6 or later/u);
      chain.passkeyConfig = { origins: [[RP]], pending_origins: [] };
      await refuses(/layout v6 or later/u);
    });

    it('a scope that already has the client', async () => {
      chain.scopes.get('s7')!.clients.push(['passkey', 'passkey:s7']);
      await refuses(/already has the passkey client \["passkey","passkey:s7"\]: nothing to do/u);
    });

    it('a scope with no NEAR owner, or none whose full-access key is in the keychain and on chain', async () => {
      chain.scopes.get('s7')!.owners = [{ Oidc: { provider: 'google', sub: '123' } }];
      await refuses(/has no Owner::Near/u);
      chain.scopes.get('s7')!.owners = [{ Near: { account_id: 'someone-else.testnet' } }];
      await refuses(/someone-else\.testnet: no key in ~\/\.near-credentials\/testnet\//u);
      chain.scopes.get('s7')!.owners = [{ Near: { account_id: OWNER } }];
      chain.accessKeys.set(OWNER, []);
      await refuses(/is not a full-access key of the account on chain/u);
    });
  });
});
