import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { isDisplaySafeLine } from '@hana-id/core/display-safe';
import { apiRpcFallbacksOf, ckdSourceOperatorProblems, duplicateJsonKey, loadEnv, MAX_API_RPC_FALLBACKS, MAX_CKD_SOURCE_OPERATORS, MIN_CKD_SOURCES, manifestPath, manifestSchema, nearOperatorProblems, operatorConflictProblems, operatorKey, parseManifest } from './index.ts';

// Without the passkey block: sandbox-dev has one (D1068) and its rules (passkey.test.ts) follow the auth origin.
const raw = (): Record<string, unknown> => {
  const m = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
  delete m.passkey;
  return m;
};

describe('loadEnv', () => {
  it('loads and validates sandbox-dev', () => {
    const env = loadEnv('sandbox-dev');
    expect(env.network).toBe('testnet');
    expect(env.ckdDomainId).toBe(2);
    // Real values once deployed: check the shape, not the IDs.
    expect(env.sharedGoogleClientIds.length).toBeGreaterThan(0);
    expect(env.sharedGoogleClientIds.every((id) => id.endsWith('.apps.googleusercontent.com'))).toBe(true);
  });

  it('rejects path-like names', () => {
    expect(() => loadEnv('../x')).toThrow();
  });
});

describe('manifestSchema: Google clients', () => {
  it('requires sharedGoogleClientIds', () => {
    const { sharedGoogleClientIds: _, ...rest } = raw();
    expect(manifestSchema.safeParse(rest).success).toBe(false);
    expect(manifestSchema.safeParse({ ...rest, sharedGoogleClientIds: [] }).success).toBe(true);
  });

  it('allows at most 5 shared clients, without duplicates or whitespace', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}.apps.googleusercontent.com`);
    expect(manifestSchema.safeParse({ ...raw(), sharedGoogleClientIds: ids(5) }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...raw(), sharedGoogleClientIds: ids(6) }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...raw(), sharedGoogleClientIds: ['a', 'a'] }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...raw(), sharedGoogleClientIds: ['a b'] }).success).toBe(false);
  });

  it('rejects a client that is both shared and a global-scope client', () => {
    const own = manifestSchema.safeParse({ ...raw(), googleClientIds: ['x.apps'], sharedGoogleClientIds: ['x.apps'] });
    expect(own.success).toBe(false);
    expect(own.error?.issues[0]?.message).toContain('either shared or a scope');
    const console = manifestSchema.safeParse({ ...raw(), consoleAudiences: [['google', 'c.apps']], sharedGoogleClientIds: ['c.apps'] });
    expect(console.success).toBe(false);
  });
});

describe('manifestSchema: Durable Object location', () => {
  const withLocation = (durableObjectLocation: unknown) => {
    const m = raw();
    return { ...m, cloudflare: { ...(m.cloudflare as Record<string, unknown>), durableObjectLocation } };
  };

  it('is optional', () => {
    const m = raw();
    const { durableObjectLocation: _, ...cloudflare } = m.cloudflare as Record<string, unknown>;
    expect(manifestSchema.safeParse({ ...m, cloudflare }).success).toBe(true);
  });

  it('accepts only Cloudflare location hints', () => {
    for (const hint of ['apac', 'weur', 'enam']) expect(manifestSchema.safeParse(withLocation(hint)).success).toBe(true);
    for (const bad of ['asia', 'APAC', '', 1]) expect(manifestSchema.safeParse(withLocation(bad)).success).toBe(false);
  });
});

describe('manifestSchema: rpcFallback', () => {
  it('is optional, https only, and not rpc itself', () => {
    // Without an email issuer: with one, rpcFallback is required outside local* envs (D263, tested below).
    const { rpcFallback: _, rpcFallbackSpares: _spares, emailIssuer: _issuer, ...base } = raw();
    expect(manifestSchema.safeParse(base).success).toBe(true);
    expect(manifestSchema.parse({ ...base, rpcFallback: 'https://rpc.testnet.example' }).rpcFallback).toBe('https://rpc.testnet.example');
    const http = manifestSchema.safeParse({ ...base, rpcFallback: 'http://rpc.testnet.example' });
    expect(http.success).toBe(false);
    expect(http.error?.issues[0]?.message).toContain('https');
    expect(manifestSchema.safeParse({ ...base, rpcFallback: 'not a url' }).success).toBe(false);
    const same = manifestSchema.safeParse({ ...base, rpcFallback: base.rpc });
    expect(same.success).toBe(false);
    expect(same.error?.issues[0]?.message).toContain('different endpoint');
  });

  it('is another provider than rpc (registrable domain) outside local* envs: a member path is confirmed on both (D263)', () => {
    const { rpcFallback: _, rpcFallbackSpares: _spares, ...base } = raw();
    const host = new URL(base.rpc as string).hostname.split('.').slice(-2).join('.');
    const sameProvider = manifestSchema.safeParse({ ...base, rpcFallback: `https://other-node.${host}` });
    expect(sameProvider.success).toBe(false);
    expect(sameProvider.error?.issues.map((i) => i.message).join()).toContain('another provider');
    expect(manifestSchema.safeParse({ ...base, rpcFallback: 'https://rpc.testnet.near.org' }).success).toBe(true);
  });
});

describe('manifestSchema: who runs the NEAR providers (D903)', () => {
  const messages = (m: Record<string, unknown>): string[] => manifestSchema.safeParse(m).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
  /** sandbox-dev as parsed, on a production network: the schema admits only testnet today, so the rule is run as the schema runs it. */
  const production = (extra: Record<string, unknown> = {}) => ({ ...manifestSchema.parse({ ...raw(), ...extra }), network: 'mainnet' });
  const paths = (m: Parameters<typeof nearOperatorProblems>[0]) => nearOperatorProblems(m).map((p) => p.path.join('.'));
  // apiRpcFallbacks[0] is rpcFallback itself, so it names the same operator (one host, one operator: D904 after PR 133's review).
  const OPERATORS = { rpcOperator: 'FastNear', rpcFallbackOperator: 'Lava', rpcFallbackSpareOperators: ['dRPC'], apiRpcFallbackOperators: ['Lava', 'dRPC', 'ZAN'] };

  it('every committed env validates as it is (sandbox-dev names no operators: one operator, FastNear, behind both is accepted on testnet)', () => {
    const names = readdirSync(manifestPath('sandbox-dev').replace(/[^/]+$/u, '')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(() => loadEnv(name), name).not.toThrow();
    const env = loadEnv('sandbox-dev');
    expect(env.rpcOperator).toBeUndefined();
    expect(env.rpcFallbackOperator).toBeUndefined();
    expect(nearOperatorProblems(env)).toEqual([]);
  });

  it('on testnet the fields are optional and may name one operator for both', () => {
    expect(messages({ ...raw(), rpcOperator: 'FastNear', rpcFallbackOperator: 'FastNear', apiRpcFallbackOperators: ['FastNear', 'dRPC', 'dRPC'] })).toEqual([]);
    expect(manifestSchema.parse({ ...raw(), rpcOperator: '  FastNear  ' }).rpcOperator).toBe('FastNear');
    expect(messages({ ...raw(), rpcOperator: 'FastNear' })).toEqual([]);
  });

  it('everywhere: a name for an endpoint the manifest has, one per API fallback, with a letter or digit, at most 64 characters', () => {
    const { rpcFallback: _, rpcFallbackSpares: _spares, emailIssuer: _issuer, ...noFallback } = raw();
    expect(messages({ ...noFallback, rpcFallbackOperator: 'Lava' })).toEqual(['rpcFallbackOperator: rpcFallbackOperator names the operator of rpcFallback, which the manifest doesn’t have']);
    const { apiRpcFallbacks: _a, ...noApi } = raw();
    expect(messages({ ...noApi, apiRpcFallbackOperators: ['dRPC'] })).toEqual(['apiRpcFallbackOperators: apiRpcFallbackOperators names the operators of apiRpcFallbacks, which the manifest doesn’t have']);
    expect(messages({ ...raw(), apiRpcFallbackOperators: ['dRPC'] })).toEqual(['apiRpcFallbackOperators: apiRpcFallbackOperators must name one operator per apiRpcFallbacks URL, in order (3, got 1)']);
    for (const bad of ['', '   ', '---', 'x'.repeat(65), 7]) expect(manifestSchema.safeParse({ ...raw(), rpcOperator: bad }).success, String(bad)).toBe(false);
    // Not display-safe (after PR 129's review): a bidi override, zero-width characters, a control, a line separator.
    for (const bad of ['Fast\u202eraeN', '\u202eFastNear', 'Fast\u200bNear', 'FastNear\u200d', 'Fast\u0007Near', 'Fast\u2028Near', 'Fast\u3164Near', 'Fast\ufe0fNear']) {
      expect(messages({ ...raw(), rpcOperator: bad }), JSON.stringify(bad)).toEqual(['rpcOperator: an operator name must not hold a control, format (bidi, zero-width), separator or other invisible character']);
      expect(manifestSchema.safeParse({ ...raw(), apiRpcFallbackOperators: ['dRPC', bad, 'Intear'] }).success, JSON.stringify(bad)).toBe(false);
    }
    for (const ok of ['FastNear', 'dRPC', 'Lava Network', 'Ankr (Mainnet)', 'Café Nodes', 'Москва RPC']) expect(messages({ ...raw(), rpcOperator: ok }), ok).toEqual([]);
    expect(manifestSchema.safeParse({ ...raw(), apiRpcFallbackOperators: [] }).success).toBe(false);
  });

  it('on a production network: both operators named, and different; the API fallbacks named too', () => {
    expect(nearOperatorProblems(production(OPERATORS))).toEqual([]);
    // Nothing declared: refused, each field named.
    expect(paths(production())).toEqual(['rpcOperator', 'rpcFallbackOperator', 'apiRpcFallbackOperators', 'rpcFallbackSpareOperators']);
    // One operator behind both, however it is written (a different domain is no proof: near.org's endpoint is FastNear's).
    for (const same of ['FastNear', 'fastnear', ' FASTNEAR ', 'Fast Near', 'Fast-NEAR', 'ＦａｓｔＮｅａｒ']) {
      const p = nearOperatorProblems(production({ ...OPERATORS, rpcFallbackOperator: same, apiRpcFallbackOperators: [same, 'dRPC', 'ZAN'] }));
      expect(p.map((x) => x.path.join('.')), same).toEqual(['rpcFallbackOperator']);
      expect(p[0]!.message, same).toBe('rpc and rpcFallback must be run by different operators on a production network (mainnet) (both are FastNear): one operator behind both makes the two-provider checks one provider’s word (D903)');
    }
    // One missing.
    expect(paths(production({ ...OPERATORS, rpcOperator: undefined }))).toEqual(['rpcOperator']);
    expect(paths(production({ ...OPERATORS, rpcFallbackOperator: undefined }))).toEqual(['rpcFallbackOperator']);
    expect(paths(production({ ...OPERATORS, apiRpcFallbackOperators: undefined }))).toEqual(['apiRpcFallbackOperators']);
    // The API's fallbacks only fail over (never compared), so they may share an operator with rpc.
    // (Its second entry is rpcFallbackSpares[0]'s host, which keeps that one's operator: one host, one operator.)
    expect(nearOperatorProblems(production({ ...OPERATORS, apiRpcFallbackOperators: ['Lava', 'dRPC', 'FastNear'] }))).toEqual([]);
    // No second provider at all: refused (the pages' checks need two).
    const { rpcFallback: _, rpcFallbackSpares: _spares, emailIssuer: _issuer, rpcFallbackOperator: _o, rpcFallbackSpareOperators: _so, ...one }: Record<string, unknown> = { ...raw(), ...OPERATORS };
    expect(paths({ ...manifestSchema.parse(one), network: 'mainnet' })).toEqual(['rpcFallback']);
    // The message for a missing operator says why.
    expect(nearOperatorProblems(production()).map((p) => p.message)[0]).toBe('rpcOperator is required on a production network (mainnet): name who runs rpc (a different domain is no proof of a different operator, D903)');
    // On testnet the same manifests pass.
    expect(nearOperatorProblems({ ...production({ ...OPERATORS, rpcFallbackOperator: 'FastNear', apiRpcFallbackOperators: ['FastNear', 'dRPC', 'dRPC'] }), network: 'testnet' })).toEqual([]);
    expect(nearOperatorProblems({ ...production(), network: 'testnet' })).toEqual([]);
  });

  it('the schema runs it: a production manifest fails on its network first today, and on the operators as well once that is admitted', () => {
    const prod = { ...raw(), network: 'mainnet' };
    expect(manifestSchema.safeParse(prod).success).toBe(false);
    expect(operatorKey(' Fast-NEAR ')).toBe('fastnear');
  });
});

describe('operator names: the shared display-safety rule (D904), as the copy refused before', () => {
  // The schema's own pattern before it used @hana-id/core's rule, as written then.
  const OLD_UNSAFE_OPERATOR_CHAR = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\u{e0100}-\u{e01ef}]/u;

  it('accepts and refuses the same code points, alone and inside a name, but for lone surrogates, now refused (PR 160’s review)', () => {
    const differ: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const lone = cp >= 0xd800 && cp <= 0xdfff;
      const c = lone ? String.fromCharCode(cp) : String.fromCodePoint(cp);
      for (const v of [c, `Fast${c}Near`]) if (isDisplaySafeLine(v) !== (!lone && !OLD_UNSAFE_OPERATOR_CHAR.test(v))) differ.push(cp);
    }
    expect(differ).toEqual([]);
  });

  it('the schema gives the same answer and message for a sample of names', () => {
    const msg = (v: string) => manifestSchema.safeParse({ ...raw(), rpcOperator: v }).error?.issues.map((i) => i.message) ?? [];
    const unsafe = 'an operator name must not hold a control, format (bidi, zero-width), separator or other invisible character';
    for (const c of ['\ud800', '\udfff', '\u0000', '\u0085', '\u00ad', '\u034f', '\u061c', '\u115f', '\u17b5', '\u180e', '\u200b', '\u2028', '\u202e', '\u2066', '\u3164', '\ue000', '\ufe0f', '\ufeff', '\uffa0', '\u{e0041}', '\u{e01ef}']) {
      expect(msg(`Fast${c}Near`), JSON.stringify(c)).toEqual([unsafe]);
    }
    // Allowed, as before: the braille blank and unassigned code points (not in the rule). A lone surrogate, allowed
    // under D904 (to confirm), is refused since PR 160's review (D932); a well-formed pair stays fine.
    for (const ok of ['FastNear', 'Café Nodes', '日本 RPC', 'Fast\u2800Near', 'Fast\u{10ffff}Near', '🚀 Nodes']) expect(msg(ok), ok).toEqual([]);
  });
});

describe('manifestSchema: who runs the pinned CKD key\'s sources (D904)', () => {
  const messages = (m: Record<string, unknown>): string[] => manifestSchema.safeParse(m).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
  /** sandbox-dev as parsed, on a production network (the schema admits only testnet today): the rule as the schema runs it. */
  const production = (extra: Record<string, unknown> = {}) => ({ ...manifestSchema.parse({ ...raw(), ...extra }), network: 'mainnet' });
  /** sandbox-dev's recorded hosts: test.rpc.fastnear.com, rpc.testnet.near.org (FastNear runs both), near-testnet.drpc.org. */
  const hosts = () => (raw().ckdNetworkKeySource as { rpcs: string[] }).rpcs;
  const named = (a: string, b: string, c: string) => ({ ckdSourceOperators: { 'test.rpc.fastnear.com': a, 'rpc.testnet.near.org': b, 'near-testnet.drpc.org': c } });

  it('every committed env validates as it is; sandbox-dev declares none (two operators behind its three hosts, accepted on testnet)', () => {
    const names = readdirSync(manifestPath('sandbox-dev').replace(/[^/]+$/u, '')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const env = loadEnv(name);
      expect(ckdSourceOperatorProblems(env), name).toEqual([]);
    }
    const env = loadEnv('sandbox-dev');
    expect(env.ckdSourceOperators).toBeUndefined();
    expect(env.ckdNetworkKeySource?.rpcs).toEqual(['test.rpc.fastnear.com', 'rpc.testnet.near.org', 'near-testnet.drpc.org']);
    // The same manifest with its true operators declared is still fine on testnet: one operator for two hosts.
    expect(messages({ ...raw(), ...named('FastNear', 'FastNear', 'dRPC') })).toEqual([]);
  });

  it('on testnet the map is optional, may be partial, may name one operator for every host, and may declare a host ahead of a pin', () => {
    expect(messages({ ...raw(), ckdSourceOperators: { 'near-testnet.drpc.org': 'dRPC' } })).toEqual([]);
    expect(messages({ ...raw(), ...named('FastNear', 'FastNear', 'FastNear') })).toEqual([]);
    expect(messages({ ...raw(), ckdSourceOperators: { 'rpc.other.example': 'Other' } })).toEqual([]);
    expect(manifestSchema.parse({ ...raw(), ckdSourceOperators: { 'near-testnet.drpc.org': '  dRPC  ' } }).ckdSourceOperators).toEqual({ 'near-testnet.drpc.org': 'dRPC' });
    const { ckdNetworkKeySource: _s, ...noSource } = raw();
    expect(messages({ ...noSource, ...named('FastNear', 'FastNear', 'dRPC') })).toEqual([]);
  });

  it('everywhere: keys are hosts as recorded, values operator names (the same rules as rpcOperator), 1 to MAX_CKD_SOURCE_OPERATORS hosts', () => {
    for (const key of ['https://rpc.testnet.near.org', 'rpc.testnet.near.org/', 'near-testnet.drpc.org/?key=abc', 'RPC.TESTNET.NEAR.ORG', '']) {
      expect(manifestSchema.safeParse({ ...raw(), ckdSourceOperators: { [key]: 'FastNear' } }).success, key).toBe(false);
    }
    expect(manifestSchema.safeParse({ ...raw(), ckdSourceOperators: { 'localhost:3030': 'Local' } }).success).toBe(true);
    for (const bad of ['', '   ', '---', 'x'.repeat(65), 7, 'Fast\u202eraeN', 'Fast\u200bNear', 'Fast\u0007Near', 'Fast\u3164Near']) {
      expect(manifestSchema.safeParse({ ...raw(), ckdSourceOperators: { 'near-testnet.drpc.org': bad } }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(messages({ ...raw(), ckdSourceOperators: { 'near-testnet.drpc.org': 'Fast\u202eraeN' } })).toEqual(['ckdSourceOperators.near-testnet.drpc.org: an operator name must not hold a control, format (bidi, zero-width), separator or other invisible character']);
    expect(messages({ ...raw(), ckdSourceOperators: {} })).toEqual([`ckdSourceOperators: ckdSourceOperators names 1 to ${MAX_CKD_SOURCE_OPERATORS} hosts`]);
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`rpc-${i}.example`, `Operator ${i}`]));
    expect(manifestSchema.safeParse({ ...raw(), ckdSourceOperators: many(MAX_CKD_SOURCE_OPERATORS) }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...raw(), ckdSourceOperators: many(MAX_CKD_SOURCE_OPERATORS + 1) }).success).toBe(false);
  });

  it(`on a production network: every recorded host named, and ${MIN_CKD_SOURCES} different operators among them`, () => {
    expect(MIN_CKD_SOURCES).toBe(3);
    expect(ckdSourceOperatorProblems(production(named('FastNear', 'Pagoda', 'dRPC')))).toEqual([]);
    // Nothing declared: every host named in the message.
    expect(ckdSourceOperatorProblems(production())).toEqual([
      { path: ['ckdSourceOperators'], message: `ckdSourceOperators must name who runs every ckdNetworkKeySource host on a production network (mainnet); none for ${hosts().join(', ')} (a different domain is no proof of a different operator, D904)` },
    ]);
    // One missing.
    const partial = ckdSourceOperatorProblems(production({ ckdSourceOperators: { 'test.rpc.fastnear.com': 'FastNear', 'near-testnet.drpc.org': 'dRPC' } }));
    expect(partial.map((p) => p.message)).toEqual([expect.stringContaining('; none for rpc.testnet.near.org (')]);
    // sandbox-dev's real operators: three domains, two operators. Refused: FastNear alone could not pin a wrong key
    // (dRPC must agree), but two operators are not the three D100 asks for.
    expect(ckdSourceOperatorProblems(production(named('FastNear', 'FastNear', 'dRPC')))).toEqual([
      {
        path: ['ckdSourceOperators'],
        message: 'the pinned CKD key\'s sources must be run by at least 3 different operators on a production network (mainnet), got 2 (FastNear, dRPC): every source must agree, so a wrong pin needs only the operators behind them to agree on it (D904)',
      },
    ]);
    // One operator however written (operatorKey: case, spaces, punctuation, width).
    for (const same of ['fastnear', ' FAST NEAR ', 'Fast-Near', 'ＦａｓｔＮｅａｒ']) {
      const p = ckdSourceOperatorProblems(production(named('FastNear', same, 'dRPC')));
      expect(p.map((x) => x.message), same).toEqual([expect.stringContaining('got 2 (FastNear, dRPC)')]);
    }
    expect(ckdSourceOperatorProblems(production(named('FastNear', 'FastNear', 'FastNear'))).map((p) => p.message)).toEqual([expect.stringContaining('got 1 (FastNear)')]);
    // A host declared but not recorded counts for nothing (and is allowed: declared ahead of a re-pin).
    expect(ckdSourceOperatorProblems(production({ ckdSourceOperators: { ...named('FastNear', 'FastNear', 'dRPC').ckdSourceOperators, 'rpc.other.example': 'Other' } })).map((p) => p.message)).toEqual([expect.stringContaining('got 2')]);
    // A fourth recorded host of a third operator: fine (more sources of an operator already counted add nothing, and cost nothing).
    const four = { ...production(named('FastNear', 'FastNear', 'dRPC')), ckdNetworkKeySource: { ...production().ckdNetworkKeySource!, rpcs: [...hosts(), 'rpc.third.example'] } };
    expect(ckdSourceOperatorProblems({ ...four, ckdSourceOperators: { ...four.ckdSourceOperators!, 'rpc.third.example': 'Third' } })).toEqual([]);
    // A pinned key needs its source; a placeholder key does not yet (fetch-ckd-key writes both).
    const { ckdNetworkKeySource: _s, ...unrecorded } = production(named('FastNear', 'Pagoda', 'dRPC'));
    expect(ckdSourceOperatorProblems(unrecorded)).toEqual([
      { path: ['ckdNetworkKeySource'], message: 'ckdNetworkKeySource is required with a pinned ckdNetworkKey on a production network (mainnet): pin it with fetch-ckd-key, which records where the key was read (D100, D904)' },
    ]);
    expect(ckdSourceOperatorProblems({ ...unrecorded, ckdNetworkKey: 'UNSET-pin-with-fetch-ckd-key' })).toEqual([]);
    // On testnet the same manifests pass.
    for (const m of [production(), production(named('FastNear', 'FastNear', 'FastNear')), unrecorded]) expect(ckdSourceOperatorProblems({ ...m, network: 'testnet' })).toEqual([]);
  });

  it('the schema runs it after the network: a production manifest is refused on its network first today', () => {
    expect(messages({ ...raw(), network: 'mainnet' })).toEqual(expect.arrayContaining([expect.stringMatching(/^network: /u)]));
  });
});

describe('one host, one operator (D904, after PR 133\'s review)', () => {
  const messages = (m: Record<string, unknown>): string[] => manifestSchema.safeParse(m).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
  const ckd = (a: string, b: string, c: string) => ({ ckdSourceOperators: { 'test.rpc.fastnear.com': a, 'rpc.testnet.near.org': b, 'near-testnet.drpc.org': c } });

  it('every committed env validates and names no host twice with different operators', () => {
    const names = readdirSync(manifestPath('sandbox-dev').replace(/[^/]+$/u, '')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const name of names) expect(operatorConflictProblems(loadEnv(name)), name).toEqual([]);
  });

  it('the review\'s case: an API fallback named FastNear and the same host as a CKD source named Pagoda is refused, on every network', () => {
    // sandbox-dev's API list before D1082: apiRpcFallbacks[1] and the CKD source rpc.testnet.near.org were one host.
    const m = { ...raw(), apiRpcFallbacks: ['https://near-testnet.drpc.org', 'https://rpc.testnet.near.org'], apiRpcFallbackOperators: ['dRPC', 'FastNear'], ...ckd('FastNear', 'Pagoda', 'dRPC') };
    expect(messages(m)).toEqual(['ckdSourceOperators.rpc.testnet.near.org: rpc.testnet.near.org is run by FastNear in apiRpcFallbackOperators.1 but by Pagoda in ckdSourceOperators.rpc.testnet.near.org: one host has one operator (D904)']);
    // Without the cross-check the count would pass with three "operators" where there are two.
    const { apiRpcFallbackOperators: _a, ...withoutApi } = m;
    const parsed = { ...manifestSchema.parse(withoutApi), apiRpcFallbackOperators: ['dRPC', 'FastNear'], network: 'mainnet' };
    expect(ckdSourceOperatorProblems(parsed)).toEqual([]);
    expect(operatorConflictProblems(parsed).map((p) => p.path.join('.'))).toEqual(['ckdSourceOperators.rpc.testnet.near.org']);
  });

  it('D903\'s own fields against each other, and rpc against a CKD source', () => {
    // rpcFallback is apiRpcFallbacks[0] in sandbox-dev (near-testnet.drpc.org since D977).
    expect(messages({ ...raw(), rpcFallbackOperator: 'Lava', apiRpcFallbackOperators: ['dRPC', 'ZAN', 'Intear'] })).toEqual([
      'apiRpcFallbackOperators.0: near-testnet.drpc.org is run by Lava in rpcFallbackOperator but by dRPC in apiRpcFallbackOperators.0: one host has one operator (D904)',
    ]);
    expect(messages({ ...raw(), rpcOperator: 'FastNear', ckdSourceOperators: { 'test.rpc.fastnear.com': 'Pagoda' } })).toEqual([
      'ckdSourceOperators.test.rpc.fastnear.com: test.rpc.fastnear.com is run by FastNear in rpcOperator but by Pagoda in ckdSourceOperators.test.rpc.fastnear.com: one host has one operator (D904)',
    ]);
    // The same operator however written (operatorKey), a host named in one field only, or nothing declared: fine.
    expect(messages({ ...raw(), rpcOperator: 'FastNear', rpcFallbackOperator: 'd rpc', apiRpcFallbackOperators: ['D-RPC', 'ZAN', 'Intear'], ...ckd('FASTNEAR', 'FastNear', 'drpc') })).toEqual([]);
    expect(messages({ ...raw(), rpcFallbackOperator: 'Lava' })).toEqual([]);
    expect(messages({ ...raw(), ...ckd('A', 'B', 'C') })).toEqual([]);
    // A count mismatch is D903's own refusal, not compared host by host.
    expect(messages({ ...raw(), rpcFallbackOperator: 'Lava', apiRpcFallbackOperators: ['FastNear'] })).toEqual(['apiRpcFallbackOperators: apiRpcFallbackOperators must name one operator per apiRpcFallbacks URL, in order (3, got 1)']);
  });
});

describe('manifests with a key twice in one object (D904, after PR 133\'s review)', () => {
  const text = () => readFileSync(manifestPath('sandbox-dev'), 'utf8');

  it('finds the first repeated key at any depth, keys compared as JSON reads them', () => {
    expect(duplicateJsonKey('{"a":"FastNear","b":"FastNear","c":"dRPC","b":"Lava"}')).toBe('b');
    expect(duplicateJsonKey('{"x":{"a":1,"\\u0061":2}}')).toBe('x.a');
    expect(duplicateJsonKey('{"x":[{"a":1},{"a":1,"a":2}]}')).toBe('x[1].a');
    expect(duplicateJsonKey('{"a":1,"a":1}')).toBe('a');
    expect(duplicateJsonKey('{"ckdSourceOperators":{"rpc.testnet.near.org":"A","rpc.testnet.near.org":"B"}}')).toBe('ckdSourceOperators."rpc.testnet.near.org"');
    expect(duplicateJsonKey('[{"a":1,"a":2}]')).toBe('$[0].a');
    // Not duplicates: the same key in different objects, keys that only look alike in a value, escaped quotes and braces.
    expect(duplicateJsonKey('{"a":{"a":1},"b":{"a":2},"c":[{"a":1},{"a":2}]}')).toBeNull();
    expect(duplicateJsonKey('{"a":"\\"a\\":1,{\\"a\\"","b":"} , \\"a\\"","c":["a","a"],"d":"\\\\","a2":"x"}')).toBeNull();
    expect(duplicateJsonKey('{"A":1,"a":2,"a ":3}')).toBeNull();
    expect(duplicateJsonKey('{}')).toBeNull();
    expect(duplicateJsonKey('"a"')).toBeNull();
  });

  it('D935: parseManifest refuses an env named sandbox-test (reserved for the tests), which the schema alone accepts', () => {
    const dev = JSON.parse(readFileSync(manifestPath('sandbox-dev'), 'utf8')) as Record<string, unknown>;
    const asTest = JSON.stringify({ ...dev, name: 'sandbox-test' });
    expect(manifestSchema.safeParse(JSON.parse(asTest)).success).toBe(true);
    expect(() => parseManifest('sandbox-test', asTest)).toThrow('envs/sandbox-test.json: the name sandbox-test is reserved for the tests');
  });

  it('parseManifest refuses one; every committed env parses to exactly what JSON.parse and the schema give', () => {
    const t = text();
    const twice = t.replace('"network": "testnet",', '"network": "testnet",\n  "network": "testnet",');
    expect(twice).not.toBe(t);
    expect(() => parseManifest('sandbox-dev', twice)).toThrow('envs/sandbox-dev.json has a key twice in one object (network): JSON keeps only the last, which a reader of the file may not see');
    const names = readdirSync(manifestPath('sandbox-dev').replace(/[^/]+$/u, '')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    for (const name of names) {
      const own = readFileSync(manifestPath(name), 'utf8');
      expect(duplicateJsonKey(own), name).toBeNull();
      expect(loadEnv(name), name).toEqual(manifestSchema.parse(JSON.parse(own)));
    }
  });
});

describe('manifestSchema: apiRpcFallbacks (D435)', () => {
  const messages = (m: Record<string, unknown>): string[] => manifestSchema.safeParse(m).error?.issues.map((i) => i.message) ?? [];

  it('is optional; when set, 1 to MAX_API_RPC_FALLBACKS https URLs, kept in order', () => {
    const { apiRpcFallbacks: _, ...base } = raw();
    expect(manifestSchema.safeParse(base).success).toBe(true);
    const list = ['https://rpc.two.example', 'https://rpc.one.example'];
    expect(manifestSchema.parse({ ...base, apiRpcFallbacks: list }).apiRpcFallbacks).toEqual(list);
    expect(manifestSchema.safeParse({ ...base, apiRpcFallbacks: [] }).success).toBe(false);
    const many = Array.from({ length: MAX_API_RPC_FALLBACKS + 1 }, (_, i) => `https://rpc-${i}.example`);
    expect(manifestSchema.safeParse({ ...base, apiRpcFallbacks: many }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...base, apiRpcFallbacks: many.slice(0, MAX_API_RPC_FALLBACKS) }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, apiRpcFallbacks: ['not a url'] }).success).toBe(false);
  });

  it('refuses http outside a local* loopback, rpc itself and repeats', () => {
    const { apiRpcFallbacks: _, ...base } = raw();
    expect(messages({ ...base, apiRpcFallbacks: ['https://ok.example', 'http://rpc.example.com'] })).toEqual(['apiRpcFallbacks[1] must be an https URL (http only for a loopback host in local* envs)']);
    expect(messages({ ...base, apiRpcFallbacks: [base.rpc] })).toEqual(['apiRpcFallbacks must not repeat rpc (it is always asked first)']);
    expect(messages({ ...base, apiRpcFallbacks: ['https://a.example', 'https://a.example'] })).toEqual(['apiRpcFallbacks lists https://a.example twice']);
  });

  it('apiRpcFallbacksOf: the list, else rpcFallback alone, else none', () => {
    expect(apiRpcFallbacksOf({ apiRpcFallbacks: ['https://b.example', 'https://c.example'], rpcFallback: 'https://f.example' })).toEqual(['https://b.example', 'https://c.example']);
    expect(apiRpcFallbacksOf({ rpcFallback: 'https://f.example' })).toEqual(['https://f.example']);
    expect(apiRpcFallbacksOf({})).toEqual([]);
  });

  it('sandbox-dev: three testnet providers other than rpc, its rpcFallback first (dRPC: D977; then ZAN and Intear: D1082)', () => {
    const m = loadEnv('sandbox-dev');
    expect(m.network).toBe('testnet');
    expect(m.rpc).toBe('https://test.rpc.fastnear.com');
    expect(m.rpcFallback).toBe('https://near-testnet.drpc.org');
    expect(m.apiRpcFallbacks).toEqual(['https://near-testnet.drpc.org', 'https://api.zan.top/near-testnet', 'https://testnet-rpc.intea.rs']);
    // D1082: never the deprecated rpc.testnet.near.org (about 3.2 s a call, then 429), and every host a different company's.
    expect(m.apiRpcFallbacks!.some((u) => new URL(u).host.endsWith('near.org'))).toBe(false);
    expect(new Set([m.rpc, ...m.apiRpcFallbacks!].map((u) => new URL(u).host.split('.').slice(-2).join('.'))).size).toBe(4);
    // D977: the manifest names no operators (optional on testnet, D903): dRPC's independence from FastNear is assumed by
    // the repo's notes, not verified, so nothing here states it.
    expect([m.rpcOperator, m.rpcFallbackOperator, m.apiRpcFallbackOperators]).toEqual([undefined, undefined, undefined]);
    expect(m.apiRpcFallbacks?.[0]).toBe(m.rpcFallback);
    expect(m.apiRpcFallbacks).not.toContain(m.rpc);
  });
});

/** The kids sandbox-dev's identity JWKS publishes. */
const identityKids = (): string[] => (raw().identityToken as { publicKeys: { kid: string }[] }).publicKeys.map((k) => k.kid);

describe('manifestSchema: homeDerivesPerDay', () => {
  const base = raw();
  it('takes an integer of 0 or more, and is optional', () => {
    expect(manifestSchema.safeParse(base).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, homeDerivesPerDay: 0 }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, homeDerivesPerDay: 500 }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, homeDerivesPerDay: -1 }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...base, homeDerivesPerDay: 1.5 }).success).toBe(false);
  });
});

describe('manifestSchema: hanaOrgId', () => {
  const base = raw();
  it('takes an org id, and is optional', () => {
    expect(manifestSchema.safeParse({ ...base, hanaOrgId: 'org_2Yh8sJq4Lm' }).success).toBe(true);
    expect(manifestSchema.safeParse({ ...base, hanaOrgId: 'hana' }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...base, hanaOrgId: 'org_' }).success).toBe(false);
    expect(manifestSchema.safeParse({ ...base, hanaOrgId: `org_${'a'.repeat(61)}` }).success).toBe(false);
  });
});

describe('manifestSchema: watchdog', () => {
  const watchdog = (over: Record<string, unknown> = {}) => ({
    account: 'watchdog.example.testnet',
    cloudflare: { accountId: 'a'.repeat(32), workerName: 'hana-id-watchdog-test', d1Name: 'hana-id-watchdog-test' },
    alertEmails: ['a@example.com', 'b@example.com'],
    alertFrom: 'alerts@notify.example.com',
    pager: 'ntfy',
    // sandbox-dev publishes identity keys, so the watchdog pins them (D211).
    pinnedIdentityKeys: identityKids(),
    ...over,
  });
  // The service's account is also one of the contract's `watchdogs` (deploy-contract's add_watchdog).
  const withWatchdog = (w: unknown) => ({ ...raw(), watchdogs: [(w as { account?: unknown } | null)?.account], watchdog: w });
  const issues = (w: unknown) => manifestSchema.safeParse(withWatchdog(w)).error?.issues.map((i) => i.message) ?? [];

  it('takes pinned exit clients and an alarm level, refuses a duplicate, a bad provider and an out-of-range level', () => {
    expect(issues(watchdog({ pinnedExitClients: [['google', 'exit.apps'], ['email', 'hana-home']], exitAlertPerHour: 50 }))).toEqual([]);
    expect(issues(watchdog({ pinnedExitClients: [['google', 'exit.apps'], ['google', 'exit.apps']] })).join()).toContain('An exit client is pinned once');
    expect(issues(watchdog({ pinnedExitClients: [['Bad Provider', 'x']] })).join()).toContain('A provider is');
    expect(issues(watchdog({ pinnedExitClients: [] })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ pinnedExitClients: [['a', '1'], ['b', '1'], ['c', '1'], ['d', '1'], ['e', '1']] })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ exitAlertPerHour: 0 })).length).toBeGreaterThan(0);
  });

  it('is optional', () => {
    const { watchdog: _, ...base } = raw();
    expect(manifestSchema.safeParse(base).success).toBe(true);
    expect(manifestSchema.parse({ ...base, watchdogs: [watchdog().account], watchdog: watchdog() }).watchdog?.pager).toBe('ntfy');
  });

  it("must be one of the contract's watchdogs", () => {
    const { watchdogs: _, ...base } = raw();
    const msg = 'watchdog.account watchdog.example.testnet must be listed in watchdogs (the contract\'s watchdog accounts)';
    expect(manifestSchema.safeParse({ ...base, watchdog: watchdog() }).error?.issues.map((i) => i.message)).toEqual([msg]);
    expect(manifestSchema.safeParse({ ...base, watchdogs: ['other.example.testnet'], watchdog: watchdog() }).error?.issues.map((i) => i.message)).toEqual([msg]);
    expect(manifestSchema.safeParse({ ...base, watchdogs: ['other.example.testnet', watchdog().account], watchdog: watchdog() }).success).toBe(true);
  });

  it('accepts each paging app and an UNSET Cloudflare account id', () => {
    for (const pager of ['ntfy', 'pushover', 'pagerduty']) expect(issues(watchdog({ pager }))).toEqual([]);
    expect(issues(watchdog({ cloudflare: { ...watchdog().cloudflare, accountId: 'UNSET' } }))).toEqual([]);
    expect(issues(watchdog({ digestHourUtc: 23 }))).toEqual([]);
  });

  it('rejects bad fields', () => {
    expect(issues(watchdog({ pager: 'sms' })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ alertEmails: [] })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ alertEmails: ['not-an-email'] })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ alertFrom: 'x' })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ digestHourUtc: 24 })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ cloudflare: { ...watchdog().cloudflare, accountId: 'ABC' } }))[0]).toContain('Cloudflare account id');
    expect(issues(watchdog({ cloudflare: { ...watchdog().cloudflare, workerName: 'Bad_Name' } }))[0]).toContain('Worker name');
    expect(issues(watchdog({ account: 'Not An Account' })).length).toBeGreaterThan(0);
  });

  it('takes an optional https origin as its url (the admin Worker reads the status there, C14)', () => {
    expect(issues(watchdog({ url: 'https://hana-id-watchdog-test.ops.workers.dev' }))).toEqual([]);
    expect(issues(watchdog({ url: 'https://hana-id-api-test.ops.workers.dev' }))).toEqual(['watchdog.url on workers.dev must be https://hana-id-watchdog-test.<subdomain>.workers.dev']);
    expect(issues(watchdog({ url: 'https://a.b.ops.workers.dev' }))).toEqual(['watchdog.url on workers.dev must be https://hana-id-watchdog-test.<subdomain>.workers.dev']);
    expect(issues(watchdog({ url: 'https://watchdog.hana.example' }))).toEqual([]);
    expect(issues(watchdog({ url: 'http://watchdog.hana.example' }))).toEqual(['watchdog.url must be https']);
    expect(issues(watchdog({ url: 'https://watchdog.hana.example/' }))).toEqual(['watchdog.url must be an origin only (no path, query or trailing slash)']);
    expect(issues(watchdog({ url: 'https://watchdog.hana.example/status' }))).toEqual(['watchdog.url must be an origin only (no path, query or trailing slash)']);
    expect(issues(watchdog({ url: 'https://u:p@watchdog.hana.example' }))).toEqual(['watchdog.url must not carry credentials']);
    expect(issues(watchdog({ url: 'https://watchdog.hana.example:8443' }))).toEqual(['watchdog.url must not have a port']);
    expect(issues(watchdog({ url: 'not a url' }))).toEqual(['watchdog.url is not a URL']);
  });

  it('takes optional relayer funds thresholds in NEAR, critical below warn', () => {
    expect(issues(watchdog({ relayerFunds: {} }))).toEqual([]);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: 10, critical: 2 }, sessionAllowance: { warn: 1, critical: 0.2 }, ownerAllowance: { warn: 0.2, critical: 0 } } }))).toEqual([]);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: 1, critical: 1 } } }))).toEqual(['critical must be below warn']);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: 1, critical: 2 } } }))).toEqual(['critical must be below warn']);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: -1, critical: 0 } } })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: 1e9, critical: 0 } } })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ relayerFunds: { balance: { warn: 5 } } })).length).toBeGreaterThan(0);
    expect(issues(watchdog({ relayerFunds: { topUp: true } })).length).toBeGreaterThan(0);
  });

  it('is a different account from those it watches, and a different Worker from the API', () => {
    const m = raw();
    for (const field of ['signer', 'relayer', 'owner', 'mpc']) {
      // (signer/relayer/owner also trip the `watchdogs` rule, since the helper lists the account there too.)
      expect(issues(watchdog({ account: m[field] }))).toContain(`watchdog.account must not be the ${field} account`);
    }
    const api = (m.cloudflare as { workerName: string }).workerName;
    expect(issues(watchdog({ cloudflare: { ...watchdog().cloudflare, workerName: api } }))[0]).toContain("differ from the API's Worker name");
    expect(issues(watchdog({ alertEmails: ['a@example.com', 'a@example.com'] }))).toEqual(['Duplicate alert email']);
  });

  describe('pinnedIssuerKeys.email (the email signer policy)', () => {
    const tp = (c: string) => c.repeat(43);
    const pins = (email: unknown) => watchdog({ pinnedIssuerKeys: { email } });

    it('is optional (absent: nothing pinned) and takes 1-of-1 and 2-of-2 policies', () => {
      expect(issues(watchdog({ pinnedIssuerKeys: {} }))).toEqual([]);
      expect(issues(pins({ required: 1, signers: { hana: [tp('a'), tp('b')] } }))).toEqual([]);
      expect(issues(pins({ required: 2, signers: { hana: [tp('a')], cosign: [tp('c')] }, jwksUrl: 'https://api.example.com/v1/email/jwks.json' }))).toEqual([]);
      const m = manifestSchema.parse({ ...withWatchdog(pins({ required: 1, signers: { hana: [tp('a')] } })) });
      expect(m.watchdog?.pinnedIssuerKeys?.email?.signers.hana).toEqual([tp('a')]);
    });

    it('pins keys by RFC 7638 thumbprint and signer ids as the contract accepts them', () => {
      expect(issues(pins({ required: 1, signers: { hana: ['short'] } }))[0]).toContain('RFC 7638 JWK thumbprint');
      expect(issues(pins({ required: 1, signers: { hana: [`${tp('a').slice(1)}+`] } }))[0]).toContain('RFC 7638 JWK thumbprint');
      expect(issues(pins({ required: 1, signers: { Hana: [tp('a')] } }))[0]).toContain('signer id');
      expect(issues(pins({ required: 1, signers: { hana: [] } })).length).toBeGreaterThan(0);
    });

    it('refuses a policy the contract could never hold', () => {
      expect(issues(pins({ required: 1, signers: {} }))).toContain('1 to 3 signers');
      expect(issues(pins({ required: 2, signers: { hana: [tp('a')] } }))).toEqual(['required must not exceed the number of signers']);
      expect(issues(pins({ required: 0, signers: { hana: [tp('a')] } })).length).toBeGreaterThan(0);
      expect(issues(pins({ required: 1, signers: { a: [tp('a')], b: [tp('b')], c: [tp('c')], d: [tp('d')] } }))).toContain('1 to 3 signers');
      const nine = 'abcdefghi'.split('').map(tp);
      expect(issues(pins({ required: 1, signers: { hana: nine.slice(0, 5), cosign: nine.slice(5) } }))).toEqual(['at most 8 pinned keys in all']);
      expect(issues(pins({ required: 1, signers: { hana: [tp('a')], cosign: [tp('a')] } }))).toEqual(['A key is pinned once, for one signer']);
      expect(issues(pins({ required: 1, signers: { hana: [tp('a'), tp('a')] } }))).toEqual(['A key is pinned once, for one signer']);
      expect(issues(pins({ required: 1, signers: { hana: [tp('a')] }, extra: true })).length).toBeGreaterThan(0);
    });

    it('needs an https JWKS URL', () => {
      expect(issues(pins({ required: 1, signers: { hana: [tp('a')] }, jwksUrl: 'http://api.example.com/jwks.json' }))[0]).toContain('watchdog.pinnedIssuerKeys.email.jwksUrl must be an https URL');
    });
  });

  describe('pinnedIdentityKeys (the identity token keys, D210, D211)', () => {
    const tp = (c: string) => c.repeat(43);

    it("sandbox-dev pins exactly the keys its JWKS publishes", () => {
      const m = manifestSchema.parse(raw());
      expect(m.watchdog?.pinnedIdentityKeys).toEqual(m.identityToken?.publicKeys.map((k) => k.kid));
    });

    it('every published identity key must be pinned; extra pins (pinned ahead) are fine', () => {
      const [active, standby] = identityKids();
      const missing = (kid: string) => `identityToken key ${kid} is not in watchdog.pinnedIdentityKeys: pin every published identity key (docs/operations.md "Identity token keys")`;
      expect(issues(watchdog({ pinnedIdentityKeys: [active] }))).toEqual([missing(standby!)]);
      const { pinnedIdentityKeys: _, ...unpinned } = watchdog();
      expect(issues(unpinned)).toEqual([missing(active!), missing(standby!)]);
      expect(issues(watchdog({ pinnedIdentityKeys: [...identityKids(), tp('n')] }))).toEqual([]);
    });

    it('optional without an identity token; thumbprints only, each once, at most 8', () => {
      const { identityToken: _, ...noIdentity } = raw();
      const { pinnedIdentityKeys: _p, ...noPins } = watchdog();
      expect(manifestSchema.safeParse({ ...noIdentity, watchdogs: [noPins.account], watchdog: noPins }).success).toBe(true);
      expect(manifestSchema.safeParse({ ...noIdentity, watchdogs: [noPins.account], watchdog: { ...noPins, pinnedIdentityKeys: [tp('a')] } }).success).toBe(true);
      const bad = (pinnedIdentityKeys: unknown) => manifestSchema.safeParse({ ...noIdentity, watchdogs: [noPins.account], watchdog: { ...noPins, pinnedIdentityKeys } }).error?.issues.map((i) => i.message) ?? [];
      expect(bad(['short'])[0]).toContain('RFC 7638 JWK thumbprint');
      expect(bad([])).toHaveLength(1);
      expect(bad([tp('a'), tp('a')])).toEqual(['An identity key is pinned once']);
      expect(bad('abcdefghi'.split('').map(tp))).toHaveLength(1);
    });
  });

});

describe('manifestSchema: near (D733)', () => {
  const withRelay = (relay: Record<string, unknown>) => ({ ...raw(), near: { demoGuestbook: 'book.example.testnet', relay } });
  const ok = { account: 'relay.example.testnet', receivers: ['book.example.testnet'] };
  const issues = (m: unknown) => {
    const r = manifestSchema.safeParse(m);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('is optional, sandbox-dev sets the guestbook and the relay, and the relay takes only its fields', () => {
    const { near: _, ...rest } = raw();
    expect(manifestSchema.safeParse(rest).success).toBe(true);
    const sandbox = loadEnv('sandbox-dev');
    expect(sandbox.near?.relay?.receivers).toEqual([sandbox.near?.demoGuestbook, sandbox.near?.demoStamps]);
    expect(issues(withRelay(ok))).toEqual([]);
    expect(manifestSchema.safeParse(withRelay({ ...ok, keys: ['ed25519:x'] })).success).toBe(false);
    expect(manifestSchema.safeParse({ ...raw(), near: { other: 1 } }).success).toBe(false);
  });

  it('keeps the relay account its own, and receivers distinct and off the signer, relayer and relay account', () => {
    const m = raw() as { signer: string; relayer: string; owner: string; mpc: string };
    for (const account of [m.signer, m.relayer, m.owner, m.mpc, 'book.example.testnet']) {
      expect(issues(withRelay({ ...ok, account })).join(' ')).toMatch(/must be its own account/u);
    }
    for (const receivers of [[m.signer], [m.relayer], [ok.account], ['a.testnet', 'a.testnet']]) {
      expect(issues(withRelay({ ...ok, receivers })).length, JSON.stringify(receivers)).toBeGreaterThan(0);
    }
  });

  it('bounds the limits as the API parses them', () => {
    for (const bad of [{ maxGasTgas: 0 }, { maxGasTgas: 301 }, { dailyBudgetNear: 0 }, { perSenderPerDay: 0 }, { perAppPerDay: 1.5 }, { activationYocto: '-1' }, { activationYocto: '10000000000000000000001' }]) {
      expect(manifestSchema.safeParse(withRelay({ ...ok, ...bad })).success, JSON.stringify(bad)).toBe(false);
    }
    expect(manifestSchema.safeParse(withRelay({ ...ok, maxGasTgas: 300, dailyBudgetNear: 0.5, activationYocto: '10000000000000000000000' })).success).toBe(true);
  });

  it('refuses a per-app cap or budget at or above the env’s (D736)', () => {
    for (const bad of [
      { perAppPerDay: 20_000 },
      { perAppPerDay: 100, relaysPerDay: 100 },
      { activationsPerAppPerDay: 1000 },
      { activationsPerAppPerDay: 50, activationsPerDay: 10 },
      { appDailyBudgetNear: 5 },
      { dailyBudgetNear: 2, appDailyBudgetNear: 3 },
      { appDailyBudgetNear: 0.0000001 },
    ]) {
      expect(issues(withRelay({ ...ok, ...bad })).join(' '), JSON.stringify(bad)).toMatch(/must be below|at least/u);
    }
    expect(issues(withRelay({ ...ok, perAppPerDay: 99, relaysPerDay: 100, activationsPerAppPerDay: 9, activationsPerDay: 10, dailyBudgetNear: 2, appDailyBudgetNear: 1.5 }))).toEqual([]);
  });

  it('requireKnownAccount: a boolean; false only on testnet (the schema allows only testnet today)', () => {
    expect(issues(withRelay({ ...ok, requireKnownAccount: false }))).toEqual([]);
    expect(manifestSchema.safeParse(withRelay({ ...ok, requireKnownAccount: 'no' })).success).toBe(false);
    expect(manifestSchema.safeParse({ ...withRelay({ ...ok, requireKnownAccount: false }), network: 'mainnet' }).success).toBe(false);
  });
});

describe('manifestSchema: demoScopes (D1069)', () => {
  it("is sandbox-dev's demo scope; optional; scope ids only, each once", () => {
    expect(loadEnv('sandbox-dev').demoScopes).toEqual(['s2']);
    const { demoScopes: _, ...without } = raw();
    expect(manifestSchema.safeParse(without).success).toBe(true);
    expect(manifestSchema.safeParse({ ...raw(), demoScopes: ['s2', 's10'] }).success).toBe(true);
    for (const bad of [[], ['s0'], ['S2'], ['2'], ['s2', 's2'], ['s2 '], Array.from({ length: 17 }, (_, i) => `s${i + 1}`)]) {
      expect(manifestSchema.safeParse({ ...raw(), demoScopes: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
