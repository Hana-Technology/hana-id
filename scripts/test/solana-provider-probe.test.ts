// The Solana provider probe (scripts/solana-provider-probe.ts), against a scripted fetch only: what it asks, the
// spacing between calls to one endpoint, what it reports, its refusals, and --record. Nothing here talks to a network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, decodeSolanaMessage, solanaAddress, solanaPlainTransfer } from '@hana-id/core';
import { SOLANA_PROVIDER_SPACING_MS } from '@hana-id/core/solana-preview';
import { CliError } from '../lib/cli.ts';
import { PROBE_USER_AGENT } from '../lib/probe-fetch.ts';
import { MAX_ACCOUNTS_PER_CALL, ONE_PROVIDER_NOTE, PROBE_LAMPORTS, describeRead, plainSendMessage, solanaProviderProbe, solanaProviderProbeCli } from '../lib/solana-provider-probe.ts';

const A = 'https://api.devnet.solana.example';
const B = 'https://solana-devnet.other.example/public';
const ORIGIN = 'https://auth.example';
const SYSTEM = '11111111111111111111111111111111';
const FROM = '4mdQGkbfrFvo5eG722xCXik4hn3xzu2EJD47g7Hd4HfH';
const TO = '964koDACp6GNSW8uL2J49CTa7kuFSQWPErgKMKK1E9QH';
const BUSY = 'dv3qDFk1DTF36Z62bNvrCXe9sKATA6xvVy6A798xxAS';
const BLOCKHASH = 'EzpZAzjH4a9uuC7N2s1ypbaXXnWeHJfjFSf1RckEF9pb';
const acct = (lamports: number) => ({ data: ['', 'base64'], executable: false, lamports, owner: SYSTEM, rentEpoch: 18446744073709551615, space: 0 });

interface Opts {
  genesis?: string;
  cors?: boolean;
  /** Answer simulateTransaction with this error instead of a success. */
  simErr?: unknown;
  /** Answer every POST with 429 after this many. */
  limitAfter?: number;
  /** One request a second, as OnFinality: a request less than 1 s after the one before is 429 (a preflight's without CORS headers). */
  perSecond?: boolean;
  /** getVoteAccounts' delinquent identities (else TO, FROM and BUSY). */
  delinquent?: string[];
  /** Refuse a getMultipleAccounts of more addresses than this with HTTP 403, as PublicNode's keyless mainnet does (10). */
  maxAccounts?: number;
  /** A Retry-After header on every 429. */
  retryAfter?: string;
}

/** A fetch that plays two devnet endpoints; records every request with the clock's time. */
function fakeFetch(per: Record<string, Opts>, now: () => number) {
  const calls: { origin: string; method: string; params: unknown[]; at: number; kind: 'OPTIONS' | 'POST'; headers: Record<string, string> }[] = [];
  const counts: Record<string, number> = {};
  const lastAt: Record<string, number> = {};
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const o = per[url.origin] ?? {};
    const cors: Record<string, string> = o.cors === false ? {} : { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    const tooSoon = o.perSecond === true && lastAt[url.origin] !== undefined && now() - (lastAt[url.origin] as number) < 1000;
    lastAt[url.origin] = now();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (init?.method === 'OPTIONS') {
      calls.push({ origin: url.origin, method: 'OPTIONS', params: [], at: now(), kind: 'OPTIONS', headers });
      if (tooSoon) return new Response(null, { status: 429 });
      return new Response(null, { status: 200, headers: cors });
    }
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ origin: url.origin, method: body.method, params: body.params, at: now(), kind: 'POST', headers });
    counts[url.origin] = (counts[url.origin] ?? 0) + 1;
    if (tooSoon || (o.limitAfter !== undefined && (counts[url.origin] as number) > o.limitAfter)) return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32029, message: 'Too Many Requests' } }), { status: 429, headers: { ...cors, ...(o.retryAfter ? { 'retry-after': o.retryAfter } : {}) } });
    if (body.method === 'getMultipleAccounts' && o.maxAccounts !== undefined && (body.params[0] as string[]).length > o.maxAccounts)
      return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32602, message: `A maximum of ${o.maxAccounts} accounts is allowed.` } }), { status: 403, headers: cors });
    const result = (() => {
      switch (body.method) {
        case 'getGenesisHash':
          return o.genesis ?? SOLANA_DEVNET_GENESIS_HASH;
        case 'getVoteAccounts':
          return { current: [{ nodePubkey: BUSY, activatedStake: 9 }], delinquent: (o.delinquent ?? [TO, FROM, BUSY]).map((nodePubkey) => ({ nodePubkey })) };
        case 'getLatestBlockhash':
          return { context: { slot: 100 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1 } };
        case 'isBlockhashValid':
          return { context: { slot: 100 }, value: body.params[0] === BLOCKHASH };
        case 'getMultipleAccounts': {
          const keys = body.params[0] as string[];
          return { context: { slot: 100 }, value: keys.map((k) => (k === FROM ? acct(1_000_000_000) : k === TO ? acct(2_000_000_000) : acct(5))) };
        }
        case 'simulateTransaction':
          if (o.simErr !== undefined) return { context: { slot: 102 }, value: { err: o.simErr, accounts: null } };
          return { context: { slot: 102 }, value: { err: null, accounts: [acct(1_000_000_000 - 5001), acct(2_000_000_001)], fee: 5000, preBalances: [1_000_000_000, 2_000_000_000, 1], replacementBlockhash: null } };
        default:
          return null;
      }
    })();
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json', ...cors } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

function harness(per: Record<string, Opts> = {}) {
  let t = 0;
  const now = () => t;
  const sleep = async (ms: number) => {
    t += ms;
  };
  const f = fakeFetch(per, now);
  const lines: string[] = [];
  return { f, lines, opts: { rpcs: [A, B] as [string, string], origin: ORIGIN, log: (l: string) => lines.push(l), fetchImpl: f.fetchFn, now, sleep } };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('solana-provider-probe: arguments', () => {
  it('refuses one endpoint, the same origin twice, plain http off the loopback, a bad origin, half a send', async () => {
    const log = () => undefined;
    await expect(solanaProviderProbeCli(['--rpc', A, '--origin', ORIGIN], log)).rejects.toThrow(/exactly two/u);
    await expect(solanaProviderProbeCli(['--rpc', `${A}/x`, '--rpc', `${A}/y`, '--origin', ORIGIN], log)).rejects.toThrow(/different origins/u);
    await expect(solanaProviderProbeCli(['--rpc', 'http://a.example', '--rpc', B, '--origin', ORIGIN], log)).rejects.toThrow(/https/u);
    await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B], log)).rejects.toThrow(/origin/u);
    for (const bad of ['https://auth.example/', 'http://auth.example', 'auth.example']) await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B, '--origin', bad], log)).rejects.toThrow(/--origin/u);
    await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B, '--origin', ORIGIN, '--from', FROM], log)).rejects.toThrow(/both --from and --to/u);
    await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B, '--origin', ORIGIN, '--from', FROM, '--to', 'nope'], log)).rejects.toThrow(CliError);
    await expect(solanaProviderProbeCli(['--rpc', A, '--rpc', B, '--origin', ORIGIN, '--from', FROM, '--to', FROM], log)).rejects.toThrow(/different/u);
  });

  it('its send: a plain SOL send of 1 lamport, as core’s own rule reads it', () => {
    const t = solanaPlainTransfer(decodeSolanaMessage(plainSendMessage(FROM, TO, PROBE_LAMPORTS, BLOCKHASH)), FROM);
    expect(t).toMatchObject({ ok: true, transfer: { from: FROM, to: TO, lamports: 1n, feeLamports: 5000n, recentBlockhash: BLOCKHASH, version: 'legacy' } });
  });
});

describe('solana-provider-probe: a run', () => {
  it('two good endpoints: every check passes, exit 0, and it reads only public data', async () => {
    const h = harness();
    expect(await solanaProviderProbe(h.opts), h.lines.join('\n')).toBe(0);
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Solana test run');
    expect(h.lines).toContain(`${A}: devnet (genesis ${SOLANA_DEVNET_GENESIS_HASH})`);
    expect(h.lines).toContain(`${A}: CORS ok for ${ORIGIN}`);
    expect(h.lines).toContain('https://solana-devnet.other.example: CORS ok for https://auth.example');
    expect(h.lines.some((l) => l.includes(`1 lamport from ${FROM} to ${TO}`) && l.includes('delinquent'))).toBe(true);
    expect(h.lines.some((l) => l.startsWith('both together: the run'))).toBe(true);
    expect(h.lines).toContain('Approve’s re-check: ok (both ran it again; neither says it fails)');
    // Read-only: never a send, an airdrop or anything that changes state.
    const methods = new Set(h.f.calls.map((c) => c.method));
    for (const m of methods) expect(['OPTIONS', 'getGenesisHash', 'getVoteAccounts', 'getMultipleAccounts', 'getLatestBlockhash', 'simulateTransaction']).toContain(m);
    // The simulation as the window asks it: no signature check, its own blockhash kept.
    for (const c of h.f.calls.filter((x) => x.method === 'simulateTransaction')) expect(c.params[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: false, encoding: 'base64' });
    // Only the first endpoint is asked for the validators and the blockhash.
    expect(h.f.calls.filter((c) => c.method === 'getVoteAccounts' || c.method === 'getLatestBlockhash').every((c) => c.origin === A)).toBe(true);
  });

  it('every request to one endpoint at least the spacing after the one before, the preflight included', { retry: 0 }, async () => {
    // The probe's own clock and timers (Date.now and setTimeout), faked: one virtual clock that both endpoints' waits
    // share, each wait ending exactly when it is due. On the real clock the time the fake fetch reads at a send also
    // counts the probe's own work between its stamp and the send, which a loaded machine stretches; here nothing but
    // the probe's waits moves the clock, so the gaps are the probe's own and the bound is exact.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const f = fakeFetch({}, () => Date.now());
      const lines: string[] = [];
      let done = false;
      const run = solanaProviderProbe({ rpcs: [A, B], origin: ORIGIN, log: (l) => lines.push(l), fetchImpl: f.fetchFn }).finally(() => {
        done = true;
      });
      while (!done) await vi.advanceTimersToNextTimerAsync();
      expect(await run, lines.join('\n')).toBe(0);
      for (const origin of [A, 'https://solana-devnet.other.example']) {
        const mine = f.calls.filter((c) => c.origin === origin);
        expect(mine.length).toBeGreaterThan(5);
        // The one exception: the back-to-back preflight and POST.
        const close = mine.slice(1).flatMap((c, i) => (c.at - (mine[i] as (typeof mine)[number]).at < SOLANA_PROVIDER_SPACING_MS ? [[(mine[i] as (typeof mine)[number]).kind, c.kind]] : []));
        expect(close, origin).toEqual([['OPTIONS', 'POST']]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('the preflight and the POST back to back, as a browser: reported, with what a one-a-second provider does to it', async () => {
    const h = harness({ 'https://solana-devnet.other.example': { perSecond: true } });
    // Still a pass: the window tries a refused call once more after the spacing.
    expect(await solanaProviderProbe(h.opts)).toBe(0);
    expect(h.lines).toContain(`${A}: back to back, as a browser: preflight 200, POST 200`);
    expect(h.lines).toContain("https://solana-devnet.other.example: back to back, as a browser: preflight 200, POST 429: the window's first call there is refused and tried once more after the spacing");
    const pair = h.f.calls.filter((c) => c.origin === 'https://solana-devnet.other.example' && c.at === h.f.calls.filter((x) => x.kind === 'OPTIONS' && x.origin === 'https://solana-devnet.other.example')[1]?.at);
    expect(pair.map((c) => c.kind)).toEqual(['OPTIONS', 'POST']);
  });

  it('--from and --to: that send, and no validators asked', async () => {
    const h = harness();
    expect(await solanaProviderProbe({ ...h.opts, from: TO, to: FROM })).toBe(1);
    expect(h.f.calls.some((c) => c.method === 'getVoteAccounts')).toBe(false);
    expect(h.lines).toContain(`the send: 1 lamport from ${TO} to ${FROM}`);
  });

  it('an endpoint not on devnet: exit 1 at once, nothing else asked', async () => {
    const h = harness({ 'https://solana-devnet.other.example': { genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.some((l) => l.includes('not devnet'))).toBe(true);
    expect(h.f.calls.map((c) => c.method)).toEqual(['getGenesisHash', 'getGenesisHash']);
  });

  it('an endpoint without CORS for the window’s origin: a failed check', async () => {
    const h = harness({ 'https://solana-devnet.other.example': { cors: false } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.some((l) => l.startsWith('https://solana-devnet.other.example: CORS:') && l.includes("the window can't call it"))).toBe(true);
  });

  it('an endpoint over its rate limit: its own reading and the pair fail, exit 1', async () => {
    const h = harness({ 'https://solana-devnet.other.example': { limitAfter: 2 } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.some((l) => l.startsWith('https://solana-devnet.other.example alone: unavailable (refused)'))).toBe(true);
    expect(h.lines.some((l) => l.startsWith('both together: unavailable (refused)'))).toBe(true);
  });

  it('a simulation that fails: said, exit 1', async () => {
    const h = harness({ [A]: { simErr: 'BlockhashNotFound' }, 'https://solana-devnet.other.example': { simErr: 'BlockhashNotFound' } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.some((l) => l.includes('the simulation failed: "BlockhashNotFound"'))).toBe(true);
    expect(h.lines.some((l) => l.startsWith('both together: would_fail'))).toBe(true);
  });

  it('--record: every request and answer, and recordings.json marked as real', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'solana-probe-'));
    dirs.push(dir);
    const h = harness();
    expect(await solanaProviderProbe({ ...h.opts, record: dir })).toBe(0);
    const files = readdirSync(dir);
    expect(files).toContain('recordings.json');
    expect(files.some((f) => f.endsWith('-simulateTransaction.json'))).toBe(true);
    const bundle = JSON.parse(readFileSync(join(dir, 'recordings.json'), 'utf8')) as { real: boolean; records: { request: { method: string } }[] };
    expect(bundle.real).toBe(true);
    // Every POST but the CORS checks' (two per endpoint).
    expect(bundle.records.length).toBe(h.f.calls.filter((c) => c.kind === 'POST').length - 4);
  });
});

describe('describeRead', () => {
  const t = { from: FROM, to: TO, lamports: 1n, feeLamports: 5000n, recentBlockhash: BLOCKHASH, version: 'legacy' as const };
  const a = (lamports: bigint) => ({ lamports, owner: SYSTEM, data: '', executable: false });
  it('ok only when the sender falls by exactly the amount and the fee, and the recipient rises by the amount', () => {
    expect(describeRead({ kind: 'read', beforeSlot: 1, slot: 2, before: [a(10_000n), a(0n)], simulation: { ok: true, after: [a(4_999n), a(1n)], pre: null, fee: null } }, t).ok).toBe(true);
    expect(describeRead({ kind: 'read', beforeSlot: 1, slot: 2, before: [a(10_000n), a(0n)], simulation: { ok: true, after: [a(4_998n), a(1n)], pre: null, fee: null } }, t).line).toMatch(/fell by 5002/u);
    expect(describeRead({ kind: 'unavailable', why: 'refused' }, t)).toEqual({ ok: false, line: 'unavailable (refused)' });
  });
});

describe('solana-provider-probe: --network mainnet', () => {
  const mainnet = { [A]: { genesis: SOLANA_MAINNET_GENESIS_HASH }, 'https://solana-devnet.other.example': { genesis: SOLANA_MAINNET_GENESIS_HASH } };

  it('two mainnet endpoints: the same checks against mainnet’s genesis hash, the engine on mainnet, exit 0', async () => {
    const h = harness(mainnet);
    expect(await solanaProviderProbe({ ...h.opts, network: 'mainnet' }), h.lines.join('\n')).toBe(0);
    expect(h.lines).toContain(`${A}: mainnet (genesis ${SOLANA_MAINNET_GENESIS_HASH})`);
    expect(h.lines.some((l) => l.includes("two delinquent mainnet validators' identities"))).toBe(true);
    expect(h.lines.some((l) => l.startsWith('both together: the run'))).toBe(true);
    expect(h.lines).toContain('Approve’s re-check: ok (both ran it again; neither says it fails)');
    expect(h.lines.at(-1)).toBe('result: both endpoints support the Solana mainnet test run');
    // The engine asked each endpoint's genesis hash again (it proves the network on every run), and nothing changes state.
    expect(h.f.calls.filter((c) => c.method === 'getGenesisHash').length).toBeGreaterThan(4);
    for (const m of new Set(h.f.calls.map((c) => c.method))) expect(['OPTIONS', 'getGenesisHash', 'getVoteAccounts', 'getMultipleAccounts', 'getLatestBlockhash', 'simulateTransaction']).toContain(m);
    for (const c of h.f.calls.filter((x) => x.method === 'simulateTransaction')) expect(c.params[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: false });
  });

  it('a devnet endpoint under --network mainnet: stops after the identity check, exit 1', async () => {
    const h = harness({ [A]: { genesis: SOLANA_MAINNET_GENESIS_HASH } });
    expect(await solanaProviderProbe({ ...h.opts, network: 'mainnet' })).toBe(1);
    expect(h.lines.some((l) => l.startsWith('https://solana-devnet.other.example') && l.endsWith(`: genesis hash "${SOLANA_DEVNET_GENESIS_HASH}", not mainnet's ${SOLANA_MAINNET_GENESIS_HASH}: stopping`)), h.lines.join('\n')).toBe(true);
    expect(h.f.calls.map((c) => c.method)).toEqual(['getGenesisHash', 'getGenesisHash']);
  });

  it('the CLI: --network devnet or mainnet only; the token run stays devnet only; --network reaches the probe', async () => {
    const log = () => undefined;
    for (const bad of ['testnet', 'mainnet-beta', 'Mainnet', '']) await expect(solanaProviderProbeCli(['--network', bad, '--rpc', A, '--rpc', B, '--origin', ORIGIN], log)).rejects.toThrow(/--network .*devnet or mainnet/u);
    await expect(solanaProviderProbeCli(['--network', 'mainnet', '--rpc', A, '--rpc', B, '--origin', ORIGIN, '--token-from', FROM], log)).rejects.toThrow(/--token-from is devnet only/u);
    await expect(solanaProviderProbe({ ...harness().opts, network: 'testnet' as never })).rejects.toThrow(CliError);
  });
});

// D1173: --rpc once with --network mainnet, the staff mainnet demo's one-provider mode, said on the first and last lines.
describe('solana-provider-probe: one provider with --network mainnet (D1173)', () => {
  const one = (per: Record<string, Opts> = { [A]: { genesis: SOLANA_MAINNET_GENESIS_HASH } }) => {
    const h = harness(per);
    return { ...h, opts: { ...h.opts, rpcs: [A] as [string], network: 'mainnet' as const } };
  };

  it('the same checks on the one endpoint, the window’s engine on it alone, the note first and last, exit 0', async () => {
    const h = one();
    expect(await solanaProviderProbe(h.opts), h.lines.join('\n')).toBe(0);
    expect(h.lines[0]).toBe(ONE_PROVIDER_NOTE);
    expect(h.lines.at(-1)).toBe(ONE_PROVIDER_NOTE);
    expect(ONE_PROVIDER_NOTE).toMatch(/one-provider mode \(D1173\)/u);
    expect(ONE_PROVIDER_NOTE).toMatch(/row 7\.31/u);
    expect(h.lines).toContain(`${A}: mainnet (genesis ${SOLANA_MAINNET_GENESIS_HASH})`);
    expect(h.lines.some((l) => l.startsWith('the window’s engine on the one provider: the run, read at slot'))).toBe(true);
    expect(h.lines).toContain('Approve’s re-check: ok (the one provider ran it again; it doesn’t say it fails)');
    expect(h.lines.at(-2)).toBe('result: the one endpoint supports the Solana mainnet test run in the one-provider mode (D1173: the staff demo only)');
    expect(new Set(h.f.calls.map((c) => c.origin))).toEqual(new Set([A]));
  });

  it('H the one endpoint on devnet under --network mainnet: stops, exit 1', async () => {
    const h = one({});
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.some((l) => l.endsWith(`not mainnet's ${SOLANA_MAINNET_GENESIS_HASH}: stopping`))).toBe(true);
  });

  it('H a run that fails on it: exit 1 (one provider is not a free pass)', async () => {
    const h = one({ [A]: { genesis: SOLANA_MAINNET_GENESIS_HASH, simErr: 'AccountNotFound' } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    expect(h.lines.at(-2)).toMatch(/^result: \d+ check\(s\) failed: see above$/u);
    expect(h.lines.at(-1)).toBe(ONE_PROVIDER_NOTE);
  });

  it('with --vault-origin: the vault’s reader built as a demo build’s, on the one provider, no slot gap to compare', async () => {
    const h = one();
    expect(await solanaProviderProbe({ ...h.opts, vaultOrigin: 'https://vault.example' }), h.lines.join('\n')).toBe(0);
    expect(h.lines).toContain("the vault's check (mainnet, one provider: the staff demo’s mode, D1173, from https://vault.example):");
    expect(h.lines.some((l) => l.includes('no second to compare'))).toBe(true);
    expect(h.lines.at(-2)).toBe('result: the one endpoint supports the Solana mainnet test run and the vault’s network check in the one-provider mode (D1173: the staff demo only)');
  });

  it('H one --rpc without --network mainnet, three, or none: refused with the rule', async () => {
    const log = () => undefined;
    await expect(solanaProviderProbeCli(['--rpc', A, '--origin', ORIGIN], log)).rejects.toThrow(/one only with --network mainnet/u);
    await expect(solanaProviderProbeCli(['--network', 'devnet', '--rpc', A, '--origin', ORIGIN], log)).rejects.toThrow(/exactly two/u);
    await expect(solanaProviderProbeCli(['--network', 'mainnet', '--origin', ORIGIN], log)).rejects.toThrow(/exactly two/u);
    await expect(solanaProviderProbeCli(['--network', 'mainnet', '--rpc', A, '--rpc', B, '--rpc', 'https://c.example', '--origin', ORIGIN], log)).rejects.toThrow(/exactly two/u);
    await expect(solanaProviderProbe({ ...harness().opts, rpcs: [A] })).rejects.toThrow(CliError);
    await expect(solanaProviderProbeCli(['--network', 'mainnet', '--rpc', 'http://a.example', '--origin', ORIGIN], log)).rejects.toThrow(/https/u);
  });

  it('the CLI takes one --rpc with --network mainnet', async () => {
    const h = one();
    const lines: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = h.opts.fetchImpl;
    try {
      expect(await solanaProviderProbeCli(['--network', 'mainnet', '--rpc', A, '--origin', ORIGIN, '--spacing-ms', '0'], (l) => lines.push(l))).toBe(0);
    } finally {
      globalThis.fetch = real;
    }
    expect(lines[0]).toBe(ONE_PROVIDER_NOTE);
    expect(lines.at(-1)).toBe(ONE_PROVIDER_NOTE);
  });
});

describe('solana-provider-probe: what it sends a provider', () => {
  it('every request names only the generic client: no user, account or machine', async () => {
    const h = harness();
    expect(await solanaProviderProbe(h.opts)).toBe(0);
    for (const c of h.f.calls) {
      expect(c.headers['user-agent']).toBe(PROBE_USER_AGENT);
      expect(Object.keys(c.headers).every((k) => ['content-type', 'user-agent', 'origin', 'access-control-request-method', 'access-control-request-headers'].includes(k)), JSON.stringify(c.headers)).toBe(true);
    }
  });

  it('the quiet accounts are read 10 at a time (PublicNode’s keyless limit), stopping once two are found', async () => {
    const many = Array.from({ length: 25 }, (_, i) => solanaAddress(new Uint8Array(32).fill(i + 1)));
    // Only FROM and TO are funded System accounts; they sit in the third call's batch.
    const h = harness({ [A]: { delinquent: [...many, FROM, TO], maxAccounts: MAX_ACCOUNTS_PER_CALL } });
    expect(await solanaProviderProbe(h.opts), h.lines.join('\n')).toBe(0);
    const reads = h.f.calls.filter((c) => c.origin === A && c.method === 'getMultipleAccounts' && (c.params[0] as string[]).length !== 2);
    expect(reads.length).toBeGreaterThan(1);
    for (const c of reads) expect((c.params[0] as string[]).length).toBeLessThanOrEqual(MAX_ACCOUNTS_PER_CALL);
  });

  it('no cap on the candidates: two funded identities after 120 unfunded ones are still found', async () => {
    // A leading zero byte spells a leading "1", so all 120 sort before FROM ("4…") and TO ("9…").
    const many = Array.from({ length: 120 }, (_, i) => solanaAddress(Uint8Array.from([0, i + 1, ...new Uint8Array(30).fill(7)])));
    const h = harness({ [A]: { delinquent: [...many, FROM, TO], maxAccounts: MAX_ACCOUNTS_PER_CALL } });
    expect(await solanaProviderProbe(h.opts), h.lines.join('\n')).toBe(0);
    expect(h.lines.some((l) => l.includes(`1 lamport from ${FROM} to ${TO}`))).toBe(true);
    expect(h.f.calls.filter((c) => c.origin === A && c.method === 'getMultipleAccounts' && (c.params[0] as string[]).length !== 2).length).toBe(12);
    // The thirteenth chunk is [FROM, TO] itself (two long, so not counted above): it found the pair past the old cap of 100.
  });

  it('a provider’s rate-limit refusal is described once, with its Retry-After', async () => {
    const h = harness({ 'https://solana-devnet.other.example': { limitAfter: 2, retryAfter: '60' } });
    expect(await solanaProviderProbe(h.opts)).toBe(1);
    const said = h.lines.filter((l) => l.includes('refused for its rate limit'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^https:\/\/solana-devnet\.other\.example: refused for its rate limit \(HTTP 429; retry-after: 60\): ".*Too Many Requests.*"$/u);
  });
});
