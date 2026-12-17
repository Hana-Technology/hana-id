// The Solana test run's source (D1104): what it asks each provider and in what order, the spacing between calls to
// one provider, devnet's genesis hash on every run, the one retry of a failed call, the agreement's one retry at
// the later slot, Approve's re-check, and every failure "unavailable". Scripted transports only: nothing here touches
// a network. And the module's place in the package: workspace only, never published.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SOLANA_PROVIDER_SPACING_MS, solanaTestRunSource } from '../../src/solana-preview/source.ts';
import { AMOUNT, FEE, FROM, GENESIS, MESSAGE, OTHER_START, REQUEST, TO, TRANSFER, type Answer, accountsAnswer, goodAnswers, scripted, simAnswer } from './fixtures.ts';

/** A clock the source's waits move on, so spacing is measured without waiting. */
function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleeps,
    sleep: async (ms: number, signal: AbortSignal) => {
      if (signal.aborted) throw new Error('aborted');
      sleeps.push(ms);
      t += ms;
    },
    tick: (ms: number) => {
      t += ms;
    },
  };
}

const setup = (a: Record<string, Answer[]>, b: Record<string, Answer[]> = a) => {
  const c = clock();
  const ta = scripted('https://a.example', a, c.now);
  const tb = scripted('https://b.example.net', b, c.now);
  const source = solanaTestRunSource({ endpoints: [ta, tb], now: c.now, sleep: c.sleep, network: 'devnet' });
  return { c, ta, tb, source };
};
const live = () => new AbortController().signal;

describe('what each provider is asked', () => {
  it('genesis, the accounts, then the run of the unsigned send: exactly as the design says', async () => {
    const { ta, tb, source } = setup(goodAnswers());
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    for (const t of [ta, tb]) {
      expect(t.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
      expect(t.calls[1]?.params).toEqual([[FROM, TO], { commitment: 'confirmed', encoding: 'base64' }]);
      const [wire, opts] = t.calls[2]?.params as [string, Record<string, unknown>];
      // One all-zero signature slot, then the message bytes exactly as they would be signed.
      expect(Buffer.from(wire, 'base64')).toEqual(Buffer.from([1, ...new Uint8Array(64), ...MESSAGE()]));
      expect(opts).toEqual({ encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', minContextSlot: 1000, accounts: { encoding: 'base64', addresses: [FROM, TO] } });
    }
  });

  it('nothing of the app or the user but the two addresses and the unsigned transaction', async () => {
    const { ta, source } = setup(goodAnswers());
    await source.run(REQUEST(), live());
    const sent = JSON.stringify(ta.calls);
    for (const word of ['appName', 'origin', 'supportId', 'signature']) expect(sent).not.toContain(word);
  });

  it('a request whose bytes aren’t the plain send it names: unavailable, nothing asked', async () => {
    const { ta, source } = setup(goodAnswers());
    expect(await source.run({ transfer: { ...TRANSFER, lamports: AMOUNT + 1n }, messageBytes: MESSAGE() }, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(await source.run({ transfer: TRANSFER, messageBytes: new Uint8Array([1, 2, 3]) }, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(await source.recheck({ transfer: { ...TRANSFER, to: FROM }, messageBytes: MESSAGE() }, live())).toBe('cannot');
    expect(ta.calls).toEqual([]);
  });

  it('two endpoints of one origin are refused', () => {
    const t = scripted('https://a.example', {});
    expect(() => solanaTestRunSource({ endpoints: [t, t], network: 'devnet' })).toThrow(/different/u);
  });
});

describe('spacing: one call after another, at least SOLANA_PROVIDER_SPACING_MS apart, per provider', () => {
  it('each provider’s calls start that far apart; the two providers side by side', async () => {
    const { ta, tb, source } = setup(goodAnswers());
    await source.run(REQUEST(), live());
    for (const t of [ta, tb]) {
      const at = t.calls.map((x) => x.at);
      for (let i = 1; i < at.length; i++) expect((at[i] as number) - (at[i - 1] as number)).toBeGreaterThanOrEqual(SOLANA_PROVIDER_SPACING_MS);
    }
    // Side by side: the second provider's first call doesn't wait for the first provider.
    expect(tb.calls[0]?.at).toBe(0);
    expect(SOLANA_PROVIDER_SPACING_MS).toBeGreaterThan(1000);
  });

  it('across runs too: a re-check right after the run waits its turn', async () => {
    const { c, ta, source } = setup(goodAnswers());
    await source.run(REQUEST(), live());
    const last = ta.calls.at(-1)?.at as number;
    expect(await source.recheck(REQUEST(), live())).toBe('ok');
    expect((ta.calls.at(-1)?.at as number) - last).toBeGreaterThanOrEqual(SOLANA_PROVIDER_SPACING_MS);
    c.tick(60_000);
    const before = c.sleeps.length;
    await source.recheck(REQUEST(), live());
    // Long after the last call: no wait at all.
    expect(c.sleeps.length).toBe(before);
  });
});

describe('devnet’s genesis hash, on every run', () => {
  it('asked on every run, and not again on the agreement’s retry within one', async () => {
    const { ta, source } = setup(goodAnswers());
    await source.run(REQUEST(), live());
    await source.run(REQUEST(), live());
    expect(ta.calls.filter((x) => x.method === 'getGenesisHash')).toHaveLength(2);
    const r = setup({ ...goodAnswers(), simulateTransaction: [simAnswer(1002), simAnswer(1012)] }, { ...goodAnswers(), simulateTransaction: [simAnswer(1002, { to: Number(OTHER_START) + 1 }), simAnswer(1012)] });
    await r.source.run(REQUEST(), live());
    expect(r.ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(2);
    expect(r.ta.calls.filter((x) => x.method === 'getGenesisHash')).toHaveLength(1);
  });

  it('another cluster’s: that provider is unavailable (chain), asked again next time, and nothing else is read from it', async () => {
    const { ta, source } = setup({ ...goodAnswers(), getGenesisHash: [{ result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
    await source.run(REQUEST(), live());
    expect(ta.calls.filter((x) => x.method === 'getGenesisHash')).toHaveLength(2);
    // Approve's re-check never runs on a provider not known to be devnet.
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('a genesis answer that isn’t devnet’s text at all', async () => {
    const { source } = setup({ ...goodAnswers(), getGenesisHash: [{ result: { hash: GENESIS } }] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
  });
});

describe('a failed call is tried once more; a second failure, or a bad answer, is unavailable', () => {
  it.each([
    ['HTTP 429', { http: 429 }],
    ['a JSON-RPC rate limit (-32029)', { error: { code: -32029, message: 'Too Many Requests' } }],
    ['a fetch the browser blocked (a preflight that took the second’s one request)', { throws: 'Failed to fetch' }],
    ['HTTP 503', { http: 503 }],
  ] as [string, Answer][])('%s once: tried again after the spacing, and the run goes on', async (_, failure) => {
    const { ta, source } = setup({ ...goodAnswers(), getMultipleAccounts: [failure, accountsAnswer(1000)] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    const at = ta.calls.filter((x) => x.method === 'getMultipleAccounts').map((x) => x.at);
    expect(at).toHaveLength(2);
    expect((at[1] as number) - (at[0] as number)).toBeGreaterThanOrEqual(SOLANA_PROVIDER_SPACING_MS);
  });

  it.each([
    ['HTTP 429 twice', [{ http: 429 }], 'refused'],
    ['a JSON-RPC refusal twice', [{ error: { code: -32005, message: 'limit' } }], 'refused'],
    ['a network failure twice', [{ throws: 'Failed to fetch' }], 'network'],
  ] as [string, Answer[], string][])('%s: unavailable (%s)', async (_, failures, why) => {
    const { ta, source } = setup({ ...goodAnswers(), simulateTransaction: failures }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why });
    expect(ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(2);
  });

  it.each([
    ['an answer over the transport’s cap (its own kind, not a broken provider)', { tooLarge: true }, 'too_large'],
    ['an answer out of shape', { text: '{"jsonrpc":"2.0","id":3,"result":{"value":[]}}' }, 'malformed'],
    ['a method the provider doesn’t have', { error: { code: -32601, message: 'Method not found' } }, 'unsupported'],
    ['a node behind the slot asked', { error: { code: -32016, message: 'Minimum context slot has not been reached' } }, 'stale'],
  ] as [string, Answer, string][])('%s: not tried again, unavailable (%s)', async (_, bad, why) => {
    const { ta, source } = setup({ ...goodAnswers(), simulateTransaction: [bad, simAnswer(1002)] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why });
    expect(ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(1);
  });

  it('a simulation at a slot below the accounts’ read: malformed', async () => {
    const { source } = setup({ ...goodAnswers(), simulateTransaction: [simAnswer(999)] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('the caller’s abort (the window’s time limit): unavailable (timeout), and no further call', async () => {
    const { ta, source } = setup({ ...goodAnswers(), simulateTransaction: [{ never: true }] }, goodAnswers());
    const ctl = new AbortController();
    const out = source.run(REQUEST(), ctl.signal);
    await new Promise((r) => setTimeout(r, 0));
    ctl.abort();
    expect(await out).toEqual({ kind: 'unavailable', why: 'timeout' });
    expect(ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(1);
  });

  it('one provider down: unavailable, whatever the other says (one answer alone is never shown)', async () => {
    const { source } = setup({ ...goodAnswers(), getMultipleAccounts: [{ http: 500 }] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'network' });
  });
});

describe('the agreement’s retry at the later slot', () => {
  it('readings that differ: both read again with the later slot as the minimum, and agree the second time', async () => {
    const { ta, tb, source } = setup(
      { ...goodAnswers(), getMultipleAccounts: [accountsAnswer(1000, Number(10_000_000_000n) + 7), accountsAnswer(1010)], simulateTransaction: [simAnswer(1002, { pre: [10_000_000_007, 2_000_000_000, 1] }), simAnswer(1012)] },
      { ...goodAnswers(1005), simulateTransaction: [simAnswer(1007), simAnswer(1012)] },
    );
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run', slot: 1012 });
    for (const t of [ta, tb]) {
      const accounts = t.calls.filter((x) => x.method === 'getMultipleAccounts');
      expect(accounts).toHaveLength(2);
      expect((accounts[1]?.params[1] as { minContextSlot: number }).minContextSlot).toBe(1007);
      const sims = t.calls.filter((x) => x.method === 'simulateTransaction');
      expect((sims[1]?.params[1] as { minContextSlot: number }).minContextSlot).toBeGreaterThanOrEqual(1007);
    }
  });

  it('still different after it: disagree, and no third reading', async () => {
    const { ta, source } = setup({ ...goodAnswers(), simulateTransaction: [simAnswer(1002, { to: 1 })] }, goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'disagree' });
    expect(ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(2);
  });

  it('both say it fails: would fail, no retry', async () => {
    const fails = simAnswer(1002, { err: 'BlockhashNotFound' });
    const { ta, source } = setup({ ...goodAnswers(), simulateTransaction: [fails] });
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'would_fail', why: 'other', err: '"BlockhashNotFound"' });
    expect(ta.calls.filter((x) => x.method === 'simulateTransaction')).toHaveLength(1);
  });

  it('the user short of funds on both: would fail for want of funds', async () => {
    const fails = simAnswer(1002, { err: { InstructionError: [0, { Custom: 1 }] } });
    const { source } = setup({ ...goodAnswers(), simulateTransaction: [fails] });
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'would_fail', why: 'funds' });
  });
});

describe('Approve’s re-check: one simulateTransaction per provider', () => {
  it('both now say it fails: fails; neither: ok; one of them: ok (not "both fail")', async () => {
    const answers = (sims: Answer[]) => ({ ...goodAnswers(), simulateTransaction: sims });
    const expired = simAnswer(1100, { err: 'BlockhashNotFound' });
    let s = setup(answers([simAnswer(1002), expired]));
    await s.source.run(REQUEST(), live());
    expect(await s.source.recheck(REQUEST(), live())).toBe('fails');
    expect(s.ta.calls.at(-1)?.method).toBe('simulateTransaction');
    expect((s.ta.calls.at(-1)?.params[1] as Record<string, unknown>).minContextSlot).toBeUndefined();
    s = setup(answers([simAnswer(1002)]));
    await s.source.run(REQUEST(), live());
    expect(await s.source.recheck(REQUEST(), live())).toBe('ok');
    s = setup(answers([simAnswer(1002), expired]), goodAnswers());
    await s.source.run(REQUEST(), live());
    expect(await s.source.recheck(REQUEST(), live())).toBe('ok');
  });

  it('a provider that can’t answer: cannot (the press goes through)', async () => {
    const s = setup({ ...goodAnswers(), simulateTransaction: [simAnswer(1002), { http: 429 }] }, goodAnswers());
    await s.source.run(REQUEST(), live());
    expect(await s.source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('the fee and amount the fixture uses', () => {
    expect([AMOUNT, FEE]).toEqual([500_000_000n, 5000n]);
  });
});

describe('the module in the package', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, string>; publishConfig: { exports: Record<string, unknown> } };
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

  it('is a workspace subpath, not published, not in the root entry, and left out of the published build', () => {
    expect(pkg.exports['./solana-preview']).toBe('./src/solana-preview/index.ts');
    expect(pkg.publishConfig.exports).not.toHaveProperty('./solana-preview');
    expect(readFileSync(join(root, 'src', 'index.ts'), 'utf8')).not.toMatch(/solana-preview/u);
    expect(readFileSync(join(root, 'tsconfig.build.json'), 'utf8')).toMatch(/"exclude": \[[^\]]*"src\/solana-preview"/u);
  });

  it('nothing else in src/ imports it', () => {
    const outside = files(join(root, 'src')).filter((f) => !relative(join(root, 'src'), f).startsWith('solana-preview'));
    for (const f of outside.filter((x) => x.endsWith('.ts'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/solana-preview/u);
  });
});

describe('the network the source is asked for (M2a, D1163): devnet by default, or mainnet; each provider must prove it', () => {
  const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  const on = (network: 'devnet' | 'mainnet', a: Record<string, Answer[]>, b: Record<string, Answer[]> = a) => {
    const c = clock();
    const ta = scripted('https://a.example', a, c.now);
    const tb = scripted('https://b.example.net', b, c.now);
    return { ta, tb, source: solanaTestRunSource({ endpoints: [ta, tb], now: c.now, sleep: c.sleep, network }) };
  };
  const mainnetAnswers = () => ({ ...goodAnswers(), getGenesisHash: [{ result: MAINNET }] });

  it('mainnet: two providers that answer mainnet-beta’s genesis hash run, as devnet’s do', async () => {
    const { ta, source } = on('mainnet', mainnetAnswers());
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
    expect(await source.recheck(REQUEST(), live())).not.toBe('cannot');
  });

  it.each([
    ['devnet’s', GENESIS],
    ['an empty string', ''],
    ['a number', 5],
    ['the hash in an object', { hash: MAINNET }],
  ])('mainnet asked, a provider answers %s: unavailable (chain), nothing else asked of it, and no re-check', async (_, genesis) => {
    const { ta, source } = on('mainnet', { ...goodAnswers(), getGenesisHash: [{ result: genesis }] }, mainnetAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('a provider re-pointed between two runs (mainnet, then devnet) is caught on the second: the hash is asked every run', async () => {
    const { ta, source } = on('mainnet', { ...goodAnswers(), getGenesisHash: [{ result: MAINNET }, { result: GENESIS }] }, mainnetAnswers());
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    expect(await source.recheck(REQUEST(), live())).not.toBe('cannot');
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
    expect(ta.calls.filter((x) => x.method === 'getGenesisHash')).toHaveLength(2);
  });

  it('a provider whose genesis call fails is not proved: no re-check on it', async () => {
    const { source } = on('mainnet', { ...goodAnswers(), getGenesisHash: [{ result: MAINNET }, { text: 'not json' }] }, mainnetAnswers());
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'unavailable' });
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('both on devnet the same way, mainnet asked: unavailable', async () => {
    const { source } = on('mainnet', goodAnswers());
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
  });

  it('devnet: a mainnet provider is unavailable (chain), the reverse rule; left out is no default (M3c): it throws at once', async () => {
    // @ts-expect-error the network is required (M3c)
    expect(() => solanaTestRunSource({ endpoints: [scripted('https://a.example', {}), scripted('https://b.example.net', {})] })).toThrow(TypeError);
    for (const network of ['devnet'] as const) {
      const { ta, source } = on(network, mainnetAnswers(), goodAnswers());
      expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
      expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
      expect(await on(network, goodAnswers()).source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    }
  });

  it.each([['mainnet-beta'], ['Mainnet'], ['testnet'], [''], ['MAINNET'], [null], ['toString'], ['__proto__']])('a network that isn’t one (%s) throws at once, before any provider is asked', (network) => {
    const ta = scripted('https://a.example', goodAnswers());
    const tb = scripted('https://b.example.net', goodAnswers());
    expect(() => solanaTestRunSource({ endpoints: [ta, tb], network: network as never })).toThrow(TypeError);
    expect([...ta.calls, ...tb.calls]).toEqual([]);
  });
});

// D1173: the staff mainnet demo's test run on one provider (PublicNode). Only with `oneProvider: true` on mainnet;
// its one reading stands for both sides of the agreement, so every rule but the second company's word still holds.
// Hostile cases are marked H.
describe('one provider: the staff mainnet demo only (D1173)', () => {
  const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  const mainnetAnswers = (o: Parameters<typeof goodAnswers>[1] = {}) => ({ ...goodAnswers(1000, o), getGenesisHash: [{ result: MAINNET }] });
  const one = (answers: Record<string, Answer[]>) => {
    const c = clock();
    const ta = scripted('https://a.example', answers, c.now);
    return { ta, source: solanaTestRunSource({ endpoints: [ta], network: 'mainnet', oneProvider: true, now: c.now, sleep: c.sleep }) };
  };

  it('runs on the one provider: genesis, accounts, the run, each once; named one(…)', async () => {
    const { ta, source } = one(mainnetAnswers());
    expect(source.name).toBe('one(https://a.example)');
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run', slot: 1002 });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
    expect(await source.recheck(REQUEST(), live())).toBe('ok');
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction', 'simulateTransaction']);
  });

  it('a run that fails is would_fail, and a re-check that fails is fails (one answer suffices both ways)', async () => {
    const { source } = one(mainnetAnswers({ err: { InstructionError: [0, { Custom: 1 }] } }));
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'would_fail' });
    expect(await source.recheck(REQUEST(), live())).toBe('fails');
  });

  it('H another cluster’s genesis hash (devnet’s): unavailable (chain), nothing else asked, no re-check', async () => {
    const { ta, source } = one({ ...goodAnswers(), getGenesisHash: [{ result: GENESIS }] });
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(ta.calls.map((x) => x.method)).toEqual(['getGenesisHash']);
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('H the genesis hash is asked on every run: re-pointed between two runs, caught', async () => {
    const { source } = one({ ...mainnetAnswers(), getGenesisHash: [{ result: MAINNET }, { result: GENESIS }] });
    expect(await source.run(REQUEST(), live())).toMatchObject({ kind: 'run' });
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source.recheck(REQUEST(), live())).toBe('cannot');
  });

  it('H a simulation below the accounts’ slot: malformed, as with two', async () => {
    const { source } = one({ ...mainnetAnswers(), simulateTransaction: [simAnswer(999)] });
    expect(await source.run(REQUEST(), live())).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('H a request whose bytes aren’t the send it names: unavailable, nothing asked', async () => {
    const { ta, source } = one(mainnetAnswers());
    expect(await source.run({ transfer: { ...TRANSFER, lamports: AMOUNT + 1n }, messageBytes: MESSAGE() }, live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(ta.calls).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['oneProvider left out', { network: 'mainnet' }],
    ['oneProvider false', { network: 'mainnet', oneProvider: false }],
    ['oneProvider a truthy string', { network: 'mainnet', oneProvider: 'true' }],
    ['devnet', { network: 'devnet', oneProvider: true }],
  ])('H one endpoint with %s: throws at once', (_, o) => {
    const ta = scripted('https://a.example', mainnetAnswers());
    expect(() => solanaTestRunSource({ endpoints: [ta], ...o } as never)).toThrow(/one endpoint only for the staff mainnet demo/u);
    expect(ta.calls).toEqual([]);
  });

  it('H one endpoint with the network left out: throws at once (the network is required since M3c)', () => {
    const ta = scripted('https://a.example', mainnetAnswers());
    expect(() => solanaTestRunSource({ endpoints: [ta], oneProvider: true } as never)).toThrow(/network must be devnet or mainnet/u);
    expect(ta.calls).toEqual([]);
  });

  it('H none, three, or two with oneProvider: throws', () => {
    const ta = scripted('https://a.example', {});
    const tb = scripted('https://b.example.net', {});
    expect(() => solanaTestRunSource({ endpoints: [] as never, network: 'mainnet', oneProvider: true })).toThrow(/two endpoints/u);
    expect(() => solanaTestRunSource({ endpoints: [ta, tb, scripted('https://c.example', {})] as never, network: 'mainnet' })).toThrow(/two endpoints/u);
    expect(() => solanaTestRunSource({ endpoints: [ta, tb], network: 'mainnet', oneProvider: true })).toThrow(/for one endpoint only/u);
    expect(() => solanaTestRunSource({ endpoints: [ta, tb], network: 'mainnet', oneProvider: false })).toThrow(/for one endpoint only/u);
  });
});
