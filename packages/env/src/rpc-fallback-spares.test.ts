// The pages' list of second NEAR providers: `rpcFallback`, then `rpcFallbackSpares` (schema.ts). Each spare stands in
// for `rpcFallback` when it fails a two-provider read, so each is held to `rpcFallback`'s independence rules.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_RPC_FALLBACK_SPARES, loadEnv, manifestPath, manifestSchema, nearOperatorProblems, rpcFallbackSpareProblems } from './index.ts';

const raw = (): Record<string, unknown> => JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
const messages = (m: Record<string, unknown>): string[] => manifestSchema.safeParse(m).error?.issues.map((i) => i.message) ?? [];
const ZAN = 'https://api.zan.top/near-testnet';

describe('manifestSchema: rpcFallbackSpares', () => {
  it('sandbox-dev: dRPC, then ZAN (another operator than FastNear), kept in order', () => {
    const env = loadEnv('sandbox-dev');
    expect(env.rpcFallback).toBe('https://near-testnet.drpc.org');
    expect(env.rpcFallbackSpares).toEqual([ZAN]);
    const list = ['https://rpc.two.example', 'https://rpc.one.example'];
    expect(manifestSchema.parse({ ...raw(), rpcFallbackSpares: list }).rpcFallbackSpares).toEqual(list);
  });

  it('is optional', () => {
    const { rpcFallbackSpares: _, ...base } = raw();
    expect(messages(base)).toEqual([]);
  });

  it(`refuses an over-long list (more than ${MAX_RPC_FALLBACK_SPARES} spares: at most 3 second providers) and an empty one`, () => {
    const many = Array.from({ length: MAX_RPC_FALLBACK_SPARES + 1 }, (_, i) => `https://rpc-${i}.example`);
    expect(MAX_RPC_FALLBACK_SPARES).toBe(2);
    expect(manifestSchema.safeParse({ ...raw(), rpcFallbackSpares: many }).success).toBe(false);
    expect(messages({ ...raw(), rpcFallbackSpares: many.slice(0, MAX_RPC_FALLBACK_SPARES) })).toEqual([]);
    expect(manifestSchema.safeParse({ ...raw(), rpcFallbackSpares: [] }).success).toBe(false);
  });

  it('refuses http outside a local* loopback, and a value that is not a URL', () => {
    expect(messages({ ...raw(), rpcFallbackSpares: ['http://api.zan.top/near-testnet'] })).toEqual(['rpcFallbackSpares[0] must be an https URL (http only for a loopback host in local* envs)']);
    expect(manifestSchema.safeParse({ ...raw(), rpcFallbackSpares: ['not a url'] }).success).toBe(false);
  });

  it('refuses rpc’s host, and rpc’s registrable domain outside local* envs: a spare must be another provider than rpc', () => {
    expect(messages({ ...raw(), rpcFallbackSpares: ['https://test.rpc.fastnear.com/other'] })).toEqual(['rpcFallbackSpares[0] must be another endpoint (host) than rpc: it stands in for rpcFallback, read beside rpc']);
    expect(messages({ ...raw(), rpcFallbackSpares: ['https://TEST.rpc.fastnear.com'] })).toEqual(['rpcFallbackSpares[0] must be another endpoint (host) than rpc: it stands in for rpcFallback, read beside rpc']);
    expect(messages({ ...raw(), rpcFallbackSpares: ['https://other.fastnear.com'] })).toEqual(['rpcFallbackSpares[0] must be another provider (registrable domain) than rpc outside local* envs (both are https://fastnear.com)']);
  });

  it('refuses a host twice in the list, rpcFallback’s included', () => {
    expect(messages({ ...raw(), rpcFallbackSpares: ['https://near-testnet.drpc.org/again'] })).toEqual(['rpcFallbackSpares[0] repeats the host near-testnet.drpc.org, already in the list (rpcFallback, then the spares): each entry must be another provider']);
    expect(messages({ ...raw(), rpcFallbackSpares: [ZAN, 'https://api.zan.top/other'] })).toEqual(['rpcFallbackSpares[1] repeats the host api.zan.top, already in the list (rpcFallback, then the spares): each entry must be another provider']);
  });

  it('refuses spares without rpcFallback', () => {
    const { rpcFallback: _, emailIssuer: _i, passkey: _p, ...base } = raw();
    expect(messages(base)).toEqual(['rpcFallbackSpares needs rpcFallback: the spares are asked only after it']);
  });

  it('a local* env may use loopback http, on other ports than rpc’s, as for rpcFallback', () => {
    const local = { name: 'local-dev', rpc: 'http://127.0.0.1:3030', rpcFallback: 'http://127.0.0.1:3031' };
    expect(rpcFallbackSpareProblems({ ...local, rpcFallbackSpares: ['http://127.0.0.1:3032'] })).toEqual([]);
    expect(rpcFallbackSpareProblems({ ...local, rpcFallbackSpares: ['http://127.0.0.1:3030'] }).map((p) => p.message)).toEqual(['rpcFallbackSpares[0] must be another endpoint (host) than rpc: it stands in for rpcFallback, read beside rpc']);
    expect(rpcFallbackSpareProblems({ ...local, rpcFallbackSpares: ['http://127.0.0.1:3031'] }).map((p) => p.message)).toEqual(['rpcFallbackSpares[0] repeats the host 127.0.0.1:3031, already in the list (rpcFallback, then the spares): each entry must be another provider']);
    expect(rpcFallbackSpareProblems({ ...local, rpcFallbackSpares: ['http://rpc.example.com'] }).map((p) => p.message)).toEqual(['rpcFallbackSpares[0] must be an https URL (http only for a loopback host in local* envs)']);
    // Outside local*, the same loopback list is refused (http).
    expect(rpcFallbackSpareProblems({ ...local, name: 'sandbox-dev', rpcFallbackSpares: ['http://127.0.0.1:3032'] }).length).toBe(1);
  });
});

describe('who runs the spares', () => {
  const production = (extra: Record<string, unknown> = {}) => ({
    ...manifestSchema.parse({ ...raw(), rpcOperator: 'FastNear', rpcFallbackOperator: 'dRPC', apiRpcFallbackOperators: ['dRPC', 'ZAN', 'Intear'], ...extra }),
    network: 'mainnet',
  });

  it('testnet: optional, and may name rpc’s operator (as rpcFallbackOperator may)', () => {
    expect(messages({ ...raw(), rpcOperator: 'FastNear', rpcFallbackSpareOperators: ['FastNear'] })).toEqual([]);
  });

  it('everywhere: one name per spare, only with spares, and one host one operator', () => {
    expect(messages({ ...raw(), rpcFallbackSpareOperators: ['ZAN', 'Other'] })).toEqual(['rpcFallbackSpareOperators must name one operator per rpcFallbackSpares URL, in order (1, got 2)']);
    const { rpcFallbackSpares: _, ...none } = raw();
    expect(messages({ ...none, rpcFallbackSpareOperators: ['ZAN'] })).toEqual(['rpcFallbackSpareOperators names the operators of rpcFallbackSpares, which the manifest doesn’t have']);
    expect(messages({ ...raw(), rpcFallbackSpareOperators: ['ZAN'], apiRpcFallbackOperators: ['dRPC', 'Ant', 'Intear'] })).toEqual(['api.zan.top is run by ZAN in rpcFallbackSpareOperators.0 but by Ant in apiRpcFallbackOperators.1: one host has one operator (D904)']);
  });

  it('a production network: each spare named, and none run by rpc’s operator', () => {
    expect(nearOperatorProblems(production({ rpcFallbackSpareOperators: ['ZAN'] }))).toEqual([]);
    expect(nearOperatorProblems(production()).map((p) => p.path.join('.'))).toEqual(['rpcFallbackSpareOperators']);
    for (const same of ['FastNear', ' fast-near ']) {
      const p = nearOperatorProblems({ ...production({ rpcFallbackSpareOperators: ['ZAN'] }), rpcFallbackSpareOperators: [same] });
      expect(p.map((x) => x.path.join('.')), same).toEqual(['rpcFallbackSpareOperators.0']);
      expect(p[0]!.message).toContain('rpc and rpcFallbackSpares[0] must be run by different operators on a production network (mainnet) (both are FastNear)');
    }
  });
});
