// One wallet per person under random use: Google and email of one address, several attempts at once, two NEAR providers
// that lag behind, logins that land late, never or unreported. Whatever happens, one scope never holds a wallet of both.
// Every choice comes from a fixed seed and is drawn before the attempts of a step start, so a run can be repeated.
import { expect, it } from 'vitest';
import { ChainDisagreement } from '../src/chain.ts';
import { walletCheck, walletResult } from '../src/one-wallet.ts';
import { type Harness, harness } from './helpers.ts';
import { HOUR, MIN, confirm, newEmail, newGoogle, newScope, request } from './one-wallet-helpers.ts';

/** mulberry32: whole numbers below `n`. */
const seeded = (seed: number) => (n: number): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
};

const FATES = ['lost', 'not sent', 'lands now', 'lands now, told', 'lands later'] as const;
const STEPS_MS = [1000, 5 * MIN, 10 * MIN + 1000, HOUR + 1000, HOUR + 7 * MIN];

async function world(h: Harness, rnd: (n: number) => number, complete: boolean, tally: Map<string, number>): Promise<string[]> {
  const [scope, google, email] = [newScope(), newGoogle(), newEmail()];
  const wallets: { method: 'google' | 'email'; at: number }[] = [];
  const has = (method: string, at: number): boolean => wallets.some((w) => w.method === method && w.at <= at);
  const lag = [0, 0];
  h.chain.standingsOnBoth = async (_scope, signIns, { atBlock }) => {
    const at = lag.map((l) => h.clock.now - l);
    const [a, b] = at.map((t) => signIns.map((s) => ({ identity: { key: h.chain.ik(scope, s.provider, s.sub), status: 'own' as const, opened: has(s.provider, t), root: null, accountEpoch: 0 }, account: null })));
    await new Promise((r) => setTimeout(r, 1));
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new ChainDisagreement('differ');
    return { standings: a!, finalMs: atBlock ? Math.min(...at) : null };
  };
  // A scope from before the check may hold a wallet without a mark.
  if (!complete && rnd(2) === 0) wallets.push({ method: rnd(2) ? 'google' : 'email', at: 1 });
  await confirm(google, email, 5);

  const attempt = async (d: { method: 'google' | 'email'; unread: boolean; fate: (typeof FATES)[number]; late: number }): Promise<void> => {
    if (has(d.method, h.clock.now)) return;
    if (d.method === 'google') await confirm(google, email, h.clock.now);
    const req = request(h, scope, [d.method, d.method === 'google' ? google : email], { complete, unread: d.unread });
    const a = await walletCheck(h.deps, undefined, req);
    const word = a.result === 'open' ? a.how : a.reason;
    tally.set(word, (tally.get(word) ?? 0) + 1);
    if (a.result !== 'open') return;
    if (d.fate === 'not sent') return walletResult(h.deps, { v: 1, scopeId: scope, markId: req.markId, outcome: 'not_sent' });
    if (d.fate === 'lost') return;
    // A login lands while its token is good: before the token's end.
    wallets.push({ method: d.method, at: h.clock.now + (d.fate === 'lands later' ? Math.floor((d.late / 1000) * (req.marks[0]!.tokenEndMs - h.clock.now)) : 0) });
    if (d.fate === 'lands now, told') await walletResult(h.deps, { v: 1, scopeId: scope, markId: req.markId, outcome: 'has_wallet' });
  };
  for (let step = 0; step < 6; step++) {
    for (const i of [0, 1]) lag[i] = rnd(3) ? 1500 : rnd(20 * MIN);
    const drawn = Array.from({ length: 1 + rnd(3) }, () => ({ method: rnd(2) ? ('google' as const) : ('email' as const), unread: rnd(6) === 0, fate: FATES[rnd(FATES.length)]!, late: rnd(1000) }));
    await Promise.all(drawn.map(attempt));
    h.clock.now += STEPS_MS[rnd(STEPS_MS.length)]!;
  }
  return [...new Set(wallets.map((w) => w.method))];
}

for (const complete of [true, false]) {
  it(`40 random people, ${complete ? 'every wallet has a mark' : 'a wallet may have none'}: never a Google and an email wallet`, { retry: 0, timeout: 60_000 }, async () => {
    const rnd = seeded(complete ? 20261222 : 20261223);
    const tally = new Map<string, number>();
    for (let i = 0; i < 40; i++) expect(await world(await harness(), rnd, complete, tally), `person ${i}`).not.toHaveLength(2);
    // The run went where it should: wallets opened, attempts were refused, and ended ones were replaced.
    for (const word of ['first', 'replaced', 'in_use', 'has_wallet']) expect(tally.get(word), word).toBeGreaterThan(0);
  });
}
