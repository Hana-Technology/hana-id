// solana-provider-probe.ts --vault-origin (M2d, D1166): the vault's own Solana network check, through the vault's
// reader, against a scripted fetch only. Nothing here talks to a network. Hostile cases are marked H.
import { describe, expect, it } from 'vitest';
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH } from '@hana-id/core';
import { SOLANA_MAINNET_REASK_MS } from '../../packages/web/src/vault/solana.ts';
import { solanaProviderProbe, solanaProviderProbeCli } from '../lib/solana-provider-probe.ts';
import { SOLANA_VAULT_PROBE_RUNS, solanaVaultProbe } from '../lib/solana-vault-probe.ts';

const A = 'https://solana-a.example';
const B = 'https://solana-b.example';
const VAULT = 'https://vault.example';
const FRESH = 'EzpZAzjH4a9uuC7N2s1ypbaXXnWeHJfjFSf1RckEF9pb';

interface Provider {
  genesis?: unknown;
  /** Which hashes it calls current (default FRESH only). */
  valid?: (hash: string) => boolean;
  slot?: number;
  cors?: boolean;
  /** Answer every POST after this many with 429. */
  limitAfter?: number;
}

function fake(per: Record<string, Provider>) {
  const calls: { origin: string; method: string; params: unknown[]; headers: Record<string, string> }[] = [];
  const counts = new Map<string, number>();
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const p = per[url.origin] ?? {};
    const cors: Record<string, string> = p.cors === false ? {} : { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    if (init?.method === 'OPTIONS') {
      calls.push({ origin: url.origin, method: 'OPTIONS', params: [], headers });
      return new Response(null, { status: 204, headers: cors });
    }
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ origin: url.origin, method: body.method, params: body.params, headers });
    const n = (counts.get(url.origin) ?? 0) + 1;
    counts.set(url.origin, n);
    if (p.limitAfter !== undefined && n > p.limitAfter) return new Response(JSON.stringify({ statusCode: 429 }), { status: 429, headers: cors });
    const result = (() => {
      switch (body.method) {
        case 'getGenesisHash':
          return p.genesis ?? SOLANA_MAINNET_GENESIS_HASH;
        case 'getLatestBlockhash':
          return { context: { slot: 100 }, value: { blockhash: FRESH, lastValidBlockHeight: 1 } };
        case 'isBlockhashValid':
          return { context: { slot: p.slot ?? 1_000 }, value: (p.valid ?? ((h) => h === FRESH))(body.params[0] as string) };
        default:
          return null;
      }
    })();
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: cors });
  }) as typeof fetch;
  return { fetchFn, calls };
}

async function run(per: Record<string, Provider>, network: 'devnet' | 'mainnet' = 'mainnet') {
  const f = fake(per);
  const lines: string[] = [];
  const failures: string[] = [];
  const waits: number[] = [];
  await solanaVaultProbe({
    rpcs: [A, B],
    vaultOrigin: VAULT,
    network,
    fetchImpl: f.fetchFn,
    signal: () => new AbortController().signal,
    log: (l) => lines.push(l),
    fail: (l) => {
      lines.push(l);
      failures.push(l);
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { lines, failures, waits, calls: f.calls };
}

describe('solana vault probe: two honest mainnet providers', () => {
  it('CORS from the vault origin, the fresh hash valid, devnet’s genesis hash not valid, 10 in a row valid; read-only', async () => {
    const r = await run({ [A]: { slot: 1_002 }, [B]: { slot: 1_000 } });
    expect(r.failures, r.lines.join('\n')).toEqual([]);
    expect(r.lines).toContain(`  ${A}: CORS ok for ${VAULT}`);
    expect(r.lines).toContain(`  a fresh mainnet blockhash ${FRESH}: valid (slot gap 2)`);
    expect(r.lines).toContain("  devnet's genesis hash as the blockhash: not_valid (slot gap 2)");
    expect(r.lines.filter((l) => /^ {2}run \d+ of 10, the fresh blockhash: valid \(slot gap 2\)$/u.test(l))).toHaveLength(SOLANA_VAULT_PROBE_RUNS);
    // Every call carries the vault's origin; nothing but reads.
    for (const c of r.calls) expect(c.headers.origin).toBe(VAULT);
    // One generic client name on every request, the CORS checks included.
    for (const c of r.calls) expect(c.headers['user-agent']).toBe('chain-provider-probe');
    for (const m of new Set(r.calls.map((c) => c.method))) expect(['OPTIONS', 'getGenesisHash', 'getLatestBlockhash', 'isBlockhashValid']).toContain(m);
    expect(r.calls.filter((c) => c.method === 'getLatestBlockhash').map((c) => c.origin)).toEqual([A]);
    // The not-valid hash is devnet's genesis hash, asked of both.
    expect(r.calls.filter((c) => c.method === 'isBlockhashValid' && (c.params[0] as string) === SOLANA_DEVNET_GENESIS_HASH).map((c) => c.origin).sort()).toEqual([A, B]);
  });

  it('devnet: both prove devnet, and mainnet’s genesis hash is the not-valid one', async () => {
    const r = await run({ [A]: { genesis: SOLANA_DEVNET_GENESIS_HASH }, [B]: { genesis: SOLANA_DEVNET_GENESIS_HASH } }, 'devnet');
    expect(r.failures, r.lines.join('\n')).toEqual([]);
    expect(r.lines).toContain("  mainnet's genesis hash as the blockhash: not_valid (slot gap 0)");
  });
});

describe('solana vault probe: each hostile case fails', () => {
  it('H providers disagree: B never calls the fresh hash valid: each check fails, after one re-ask', async () => {
    const r = await run({ [A]: {}, [B]: { valid: () => false } });
    expect(r.failures.some((l) => l.includes(`a fresh mainnet blockhash ${FRESH}: not_valid`) && l.includes('expected valid'))).toBe(true);
    expect(r.waits.filter((w) => w === SOLANA_MAINNET_REASK_MS).length).toBeGreaterThan(0);
  });

  it('H one says every hash is valid: the other network’s genesis hash check fails (expected not_valid)', async () => {
    const r = await run({ [A]: {}, [B]: { valid: () => true } });
    // A says false, B true: one re-ask, still split: not_valid, as expected. Both lying: valid, a failure.
    expect(r.failures).toEqual([]);
    const both = await run({ [A]: { valid: () => true }, [B]: { valid: () => true } });
    expect(both.failures.some((l) => l.includes("devnet's genesis hash as the blockhash: valid") && l.includes('expected not_valid'))).toBe(true);
  });

  it('H the wrong genesis: B is devnet: unavailable, and B is never asked about a blockhash', async () => {
    const r = await run({ [A]: {}, [B]: { genesis: SOLANA_DEVNET_GENESIS_HASH } });
    expect(r.failures.some((l) => l.includes('unavailable (Solana RPC: the provider is not on mainnet'))).toBe(true);
    expect(r.calls.filter((c) => c.origin === B && c.method === 'isBlockhashValid')).toEqual([]);
  });

  it('H a lagging slot: 33 apart: unavailable, the gap reported', async () => {
    const r = await run({ [A]: { slot: 1_033 }, [B]: { slot: 1_000 } });
    expect(r.failures.some((l) => l.includes('too many slots apart') && l.includes('slot gap 33 (over 32)'))).toBe(true);
  });

  it('H one silent (429 after its first few calls): each check after it fails and names the 429', async () => {
    const r = await run({ [A]: {}, [B]: { limitAfter: 3 } });
    expect(r.failures.length).toBeGreaterThan(0);
    expect(r.failures.every((l) => l.includes(`${B} 429`) || l.includes('HTTP 429'))).toBe(true);
  });

  it('H no CORS for the vault origin: a failed check', async () => {
    const r = await run({ [A]: {}, [B]: { cors: false } });
    expect(r.failures.some((l) => l.startsWith(`  ${B}: CORS`) && l.includes("the vault can't call it"))).toBe(true);
  });
});

describe('solana-provider-probe --vault-origin', () => {
  const devnetPair = { [A]: { genesis: SOLANA_DEVNET_GENESIS_HASH }, [B]: { genesis: SOLANA_DEVNET_GENESIS_HASH } };

  it('refuses a vault origin that isn’t a bare origin', async () => {
    for (const bad of ['https://vault.example/', 'http://vault.example', 'vault.example']) {
      await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B, '--origin', 'https://auth.example', '--vault-origin', bad], () => undefined)).rejects.toThrow(/--vault-origin/u);
    }
  });

  it('without it, no vault check is asked or reported (today’s command, unchanged)', async () => {
    const f = fake(devnetPair);
    const lines: string[] = [];
    let t = 0;
    await solanaProviderProbe({ rpcs: [A, B], origin: 'https://auth.example', from: 'dv3qDFk1DTF36Z62bNvrCXe9sKATA6xvVy6A798xxAS', to: '964koDACp6GNSW8uL2J49CTa7kuFSQWPErgKMKK1E9QH', log: (l) => lines.push(l), fetchImpl: f.fetchFn, now: () => t, sleep: async (ms) => void (t += ms) });
    expect(lines.some((l) => l.includes("the vault's check"))).toBe(false);
    expect(f.calls.some((c) => c.method === 'isBlockhashValid')).toBe(false);
    expect(f.calls.some((c) => c.headers.origin === VAULT)).toBe(false);
  });

  it('with it, the vault’s check runs on devnet with that origin, and its failures count', async () => {
    const f = fake({ ...devnetPair, [B]: { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: () => false } });
    const lines: string[] = [];
    let t = 0;
    const code = await solanaProviderProbe({ rpcs: [A, B], origin: 'https://auth.example', vaultOrigin: VAULT, from: 'dv3qDFk1DTF36Z62bNvrCXe9sKATA6xvVy6A798xxAS', to: '964koDACp6GNSW8uL2J49CTa7kuFSQWPErgKMKK1E9QH', log: (l) => lines.push(l), fetchImpl: f.fetchFn, now: () => t, sleep: async (ms) => void (t += ms) });
    expect(lines).toContain(`the vault's check (devnet, from ${VAULT}):`);
    expect(lines.some((l) => l.includes(`a fresh devnet blockhash ${FRESH}: not_valid`) && l.includes('expected valid'))).toBe(true);
    expect(code).toBe(1);
    expect(f.calls.filter((c) => c.method === 'isBlockhashValid').every((c) => c.headers.origin === VAULT)).toBe(true);
  });
});
