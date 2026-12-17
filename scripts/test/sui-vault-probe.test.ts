// sui-provider-probe.ts --vault-origin (M2e, D1166's Sui note): the vault's own Sui network check, through the vault's
// reader (SuiGrpcView), against a scripted fetch only. Nothing here talks to a network. Hostile cases are marked H.
import { describe, expect, it } from 'vitest';
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_TESTNET_CHAIN_IDENTIFIER, type SuiObjectRef } from '@hana-id/core';

import { SUI_MAINNET_REASK_MS } from '../../packages/web/src/vault/sui-grpc.ts';
import { type GrpcProvider, OWNER, grpcFake, held } from '../../packages/web/test/vault/sui-grpc-fake.ts';
import { base58Encode, grpcCorsCheck } from '../lib/sui-provider-probe.ts';
import { SUI_VAULT_PROBE_OTHER_OWNER, SUI_VAULT_PROBE_RUNS, suiVaultProbe } from '../lib/sui-vault-probe.ts';

const A = 'https://fullnode.mainnet.sui.example';
const B = 'https://rpc-mainnet.suiscan.example';
const VAULT = 'https://vault.example';
const COIN: SuiObjectRef = { objectId: `0x${'11'.repeat(32)}`, version: 41n, digest: base58Encode(new Uint8Array(32).fill(9)) };

interface Opts {
  /** No exposed grpc-status / grpc-message on POST answers. */
  hideStatus?: boolean;
  /** Answer every POST after this many with 429. */
  limitAfter?: number;
}

/** Two scripted gRPC-web providers with CORS (the web tests' fake behind a CORS layer); records every request. */
function fake(per: Record<string, GrpcProvider & Opts>) {
  const g = grpcFake(per);
  const seen: { origin: string; kind: string; method: string; headers: Record<string, string> }[] = [];
  const counts = new Map<string, number>();
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const o = per[url.origin] ?? {};
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    seen.push({ origin: url.origin, kind: init?.method ?? 'GET', method: url.pathname.slice(1), headers });
    if (init?.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type,x-grpc-web' } });
    const n = (counts.get(url.origin) ?? 0) + 1;
    counts.set(url.origin, n);
    if (o.limitAfter !== undefined && n > o.limitAfter) return new Response('', { status: 429, headers: { 'access-control-allow-origin': '*' } });
    const res = await g.fetchFn(input, init);
    const h = new Headers(res.headers);
    h.set('access-control-allow-origin', '*');
    if (!o.hideStatus) h.set('access-control-expose-headers', 'grpc-status, grpc-message');
    return new Response(res.body, { status: res.status, headers: h });
  }) as typeof fetch;
  return { fetchFn, calls: g.calls, seen };
}

const COINS = held(COIN);
function run(per: Record<string, GrpcProvider & Opts>, network: 'testnet' | 'mainnet' = 'mainnet', runs = 2) {
  const f = fake(per);
  const lines: string[] = [];
  const failures: string[] = [];
  const waits: number[] = [];
  const done = suiVaultProbe({
    grpcs: [A, B],
    vaultOrigin: VAULT,
    network,
    owner: OWNER,
    coin: COIN,
    fetchImpl: f.fetchFn,
    signal: () => AbortSignal.timeout(5_000),
    log: (l) => lines.push(l),
    fail: (l) => {
      lines.push(l);
      failures.push(l);
    },
    corsCheck: grpcCorsCheck,
    runs,
    sleep: async (ms) => void waits.push(ms),
  });
  return { done, f, lines, failures, waits };
}

describe('the vault’s Sui check from the probe', () => {
  it('CORS from the vault origin; the coin valid; digest changed, version - 1 and another owner not valid; 10 in a row by default; read-only', async () => {
    const r = run({ [A]: { coins: COINS }, [B]: { coins: COINS, checkpoint: 1_000_003n } }, 'mainnet', SUI_VAULT_PROBE_RUNS);
    await r.done;
    expect(r.failures).toEqual([]);
    expect(r.lines[0]).toBe(`the vault's check (mainnet, from ${VAULT}):`);
    expect(r.lines.filter((l) => l.includes('CORS ok for https://vault.example'))).toHaveLength(2);
    expect(r.lines.find((l) => l.includes(`the coin ${COIN.objectId} v41`))).toMatch(/: valid \(.*checkpoint gap 3/u);
    expect(r.lines.find((l) => l.includes('digest changed'))).toMatch(/: not_valid \(/u);
    expect(r.lines.find((l) => l.includes('version - 1'))).toMatch(/: not_valid \(.*the coin status 5/u);
    expect(r.lines.find((l) => l.includes('another address'))).toMatch(/: not_valid/u);
    expect(r.lines.filter((l) => /run \d+ of 10, the coin: valid/u.test(l))).toHaveLength(10);
    // Read-only: only the two read methods, and the version - 1 question is the coin's.
    expect(new Set(r.f.calls.map((c) => c.method))).toEqual(new Set(['sui.rpc.v2.LedgerService/GetServiceInfo', 'sui.rpc.v2.LedgerService/BatchGetObjects']));
    expect(r.waits).toEqual([]);
  });

  it('every request names the generic client only, and every POST the vault origin', async () => {
    const r = run({ [A]: { coins: COINS }, [B]: { coins: COINS } });
    await r.done;
    for (const s of r.f.calls) expect(new Headers(s.init?.headers).get('user-agent')).toBe('chain-provider-probe');
    for (const s of r.f.seen) {
      expect(s.headers['user-agent']).toBe('chain-provider-probe');
      expect(s.headers.origin).toBe(VAULT);
    }
  });

  it('testnet: both must prove testnet', async () => {
    const t = { coins: COINS, chain: SUI_TESTNET_CHAIN_IDENTIFIER };
    const ok = run({ [A]: t, [B]: t }, 'testnet');
    await ok.done;
    expect(ok.failures).toEqual([]);
    expect(ok.lines[0]).toContain('(testnet,');
    const bad = run({ [A]: t, [B]: { coins: COINS } }, 'testnet');
    await bad.done;
    expect(bad.failures.every((l) => l.includes('not on testnet'))).toBe(true);
  });

  it('H providers disagree: B doesn’t hold the coin: each valid check fails, after one re-ask', async () => {
    const r = run({ [A]: { coins: COINS }, [B]: { missing: 11 } });
    await r.done;
    expect(r.failures.filter((l) => l.includes('expected valid'))).toHaveLength(3);
    expect(r.failures[0]).toMatch(/not_valid .*status 11/u);
    expect(r.waits.every((w) => w === SUI_MAINNET_REASK_MS)).toBe(true);
  });

  it('H one calls the changed digest’s coin its own (it holds every version): still not valid, both nodes’ words printed', async () => {
    const liar = new Map([...COINS, [`${COIN.objectId}@40`, { digest: COIN.digest }]]);
    const r = run({ [A]: { coins: COINS }, [B]: { coins: liar } });
    await r.done;
    expect(r.failures).toEqual([]);
    expect(r.lines.find((l) => l.includes('version - 1'))).toMatch(/not_valid .*there at v40/u);
  });

  it('H the wrong chain: B is testnet: unavailable, and B is never asked about a coin', async () => {
    const r = run({ [A]: { coins: COINS }, [B]: { coins: COINS, chain: SUI_TESTNET_CHAIN_IDENTIFIER } });
    await r.done;
    expect(r.failures.length).toBeGreaterThan(0);
    expect(r.failures.every((l) => l.includes('not on mainnet') || l.includes('CORS'))).toBe(true);
    expect(r.f.calls.filter((c) => c.origin === B && c.method.endsWith('BatchGetObjects'))).toEqual([]);
  });

  it('H a lagging node: 100 checkpoints apart: unavailable, the gap reported', async () => {
    const r = run({ [A]: { coins: COINS, checkpoint: 1_000_100n }, [B]: { coins: COINS } });
    await r.done;
    expect(r.failures[0]).toMatch(/unavailable \(.*checkpoints apart.*checkpoint gap 100 \(over 60\)/u);
  });

  it('H one silent (429 after its first few calls): each check after it fails and names the 429', async () => {
    const r = run({ [A]: { coins: COINS }, [B]: { coins: COINS, limitAfter: 4 } });
    await r.done;
    expect(r.failures.length).toBeGreaterThan(0);
    expect(r.failures.every((l) => l.includes('429'))).toBe(true);
  });

  it('H no exposed grpc-status for the vault origin: a failed check, in the vault’s words', async () => {
    const r = run({ [A]: { coins: COINS, hideStatus: true }, [B]: { coins: COINS } });
    await r.done;
    expect(r.failures.some((l) => l.includes(`${A}: CORS`) && l.includes('grpc-status') && l.includes("the vault can't call it"))).toBe(true);
  });

  it('the other owner is a fixed address nobody uses, never the sender', () => {
    expect(SUI_VAULT_PROBE_OTHER_OWNER).not.toBe(OWNER);
    expect(SUI_MAINNET_CHAIN_IDENTIFIER).not.toBe(SUI_TESTNET_CHAIN_IDENTIFIER);
  });
});
