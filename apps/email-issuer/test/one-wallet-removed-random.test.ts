// One wallet per person while sign-ins are added to a wallet, cancelled and removed: a small model of the contract, the
// API's own reads (the newest block) and the email service's (a final block, 1 to 2 seconds behind), with the real check
// in between. People act within fractions of a second of each other, which is where the two blocks differ. Whatever
// happens, the Google and the email sign-in of one address never open two wallets, unless its person removed one of them
// from the other's wallet and it then opened its own (allowed: "removed on purpose").
//
// Every choice comes from the person's own fixed seed, so a race found here fails every time.
import { expect, it } from 'vitest';
import { ChainDisagreement, ChainUnavailable, type Standing } from '../src/chain.ts';
import { walletCheck, walletResult } from '../src/one-wallet.ts';
import { harness } from './helpers.ts';
import { HOUR, MIN, confirm, newEmail, newGoogle, newScope, putMark, request } from './one-wallet-helpers.ts';

const DAY = 24 * HOUR;
type Id = { p: 'google' | 'email' | 'passkey'; s: string };
interface Account {
  root: Id;
  members: { id: Id; from: number }[];
  epoch: number;
  unlinked: string[];
}
interface Block {
  at: number;
  opened: Set<string>;
  accounts: Map<string, Account>;
}
const k = (i: Id): string => `${i.p}:${i.s}`;

/** mulberry32: whole numbers below `n`. */
const seeded = (seed: number) => (n: number): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
};

/** What one person did, when it ended in two wallets; else null. */
async function person(seed: number, tally: Map<string, number>): Promise<string[] | null> {
  const rnd = seeded(seed);
  const h = await harness();
  const scope = newScope();
  const complete = rnd(2) === 0;
  const unreadable = rnd(3) === 0;
  const G: Id = { p: 'google', s: newGoogle() };
  const E: Id = { p: 'email', s: newEmail() };
  const other = (i: Id): Id => (i === G ? E : G);
  const root: Id = [{ p: 'passkey' as const, s: 'ab'.repeat(32) }, { p: 'passkey' as const, s: 'ab'.repeat(32) }, G, E][rnd(4)]!;
  const log: string[] = [];
  const t0 = h.clock.now;
  const say = (x: string): void => void log.push(`${((h.clock.now - t0) / 1000).toFixed(1)}s ${x}`);

  // ---- the chain ----
  const blocks: Block[] = [{ at: 0, opened: new Set([k(root)]), accounts: new Map() }];
  const tip = (): Block => blocks.at(-1)!;
  const write = (f: (b: Block) => void): void => {
    const next: Block = { at: h.clock.now, opened: new Set(tip().opened), accounts: new Map([...tip().accounts].map(([key, a]) => [key, { ...a, members: [...a.members], unlinked: [...a.unlinked] }])) };
    f(next);
    blocks.push(next);
  };
  const find = (b: Block, i: Id, now: number): { status: 'own' | 'member' | 'pending'; account: Account | null } => {
    for (const a of b.accounts.values()) {
      const m = a.members.find((x) => k(x.id) === k(i));
      if (m) return { status: m.from <= now ? 'member' : 'pending', account: a };
    }
    return { status: 'own', account: b.accounts.get(k(i)) ?? null };
  };
  let lag = 1500;
  let down = false;
  h.chain.standingsOnBoth = async (_scope, signIns, { atBlock }) => {
    await new Promise((r) => setTimeout(r, 0));
    if (down) throw new ChainUnavailable('down');
    if (rnd(20) === 0) throw new ChainDisagreement('differ');
    const at = h.clock.now - lag;
    const block = blocks.findLast((b) => b.at <= at)!;
    const ik = (i: Id): string => h.chain.ik(scope, i.p, i.s);
    const standings = signIns.map((s): Standing => {
      const i = { p: s.provider, s: s.sub } as Id;
      const { status, account } = find(block, i, at);
      const ref = account && { provider: account.root.p, sub: account.root.s };
      return {
        identity: { key: ik(i), status, opened: block.opened.has(k(i)), root: status === 'own' ? null : ref, accountEpoch: account?.epoch ?? 0 },
        account: account && { root: ref!, members: account.members.map((m) => ({ key: ik(m.id), provider: m.id.p, active: m.from <= at })), epoch: account.epoch, unlinked: account.unlinked.map((u) => ik(u === k(G) ? G : E)) },
      };
    });
    return { standings, finalMs: atBlock ? at : null };
  };
  const walletOf = (i: Id): string | null => {
    const { status, account } = find(tip(), i, h.clock.now);
    return status === 'own' ? (tip().opened.has(k(i)) ? k(i) : null) : k(account!.root);
  };

  // ---- what the API does, and what lands later ----
  const queue: { at: number; run: () => void | Promise<void> }[] = [];
  /** Relayed: it lands within two seconds, or now and then only minutes later. */
  const land = (run: () => void | Promise<void>): void => void queue.push({ at: h.clock.now + (rnd(6) ? 200 + rnd(1500) : rnd(9 * MIN)), run });
  const until = async (t: number): Promise<void> => {
    for (;;) {
      queue.sort((a, b) => a.at - b.at);
      if (!queue[0] || queue[0].at > t) break;
      const next = queue.shift()!;
      h.clock.now = Math.max(h.clock.now, next.at);
      await next.run();
    }
    h.clock.now = Math.max(h.clock.now, t);
  };
  /** The real check, and what the API tells it afterwards. Null: refused, or nothing was sent. */
  const passes = async (what: string, i: Id, over: Parameters<typeof request>[3]): Promise<string | null> => {
    if (i === G) await confirm(G.s, E.s, h.clock.now);
    const req = request(h, scope, [i.p as 'google' | 'email', i.s], { complete, ...over });
    const a = await walletCheck(h.deps, undefined, req);
    const word = a.result === 'open' ? a.how : a.reason;
    tally.set(`${what} ${word}`, (tally.get(`${what} ${word}`) ?? 0) + 1);
    say(`${what} ${i.p}${over?.unread ? ' (unread)' : ''}: ${word}`);
    // "Used Google here before?" "No."
    if (a.result !== 'open') return a.reason === 'google_unknown' ? passes(what, i, { ...over, noGoogleHere: true }) : null;
    if (rnd(8)) return req.markId;
    await walletResult(h.deps, { v: 1, scopeId: scope, markId: req.markId, outcome: 'not_sent' });
    return null;
  };
  /** It was removed from the other one's wallet on purpose: from then on two wallets are its person's own choice. */
  let onPurpose = false;
  const login = async (i: Id): Promise<void> => {
    const { status } = find(tip(), i, h.clock.now);
    const unread = unreadable && rnd(3) === 0;
    if (!unread && (status === 'pending' || walletOf(i))) return;
    const end = h.clock.now + (i === G ? HOUR : 10 * MIN);
    const markId = await passes('login', i, { unread });
    if (!markId) return;
    land(async () => {
      const now = find(tip(), i, h.clock.now).status;
      if (h.clock.now >= end || now === 'pending') return say(`the login of ${i.p} fails`);
      if (now === 'own' && !tip().opened.has(k(i))) {
        const theirs = find(tip(), other(i), h.clock.now).account;
        if (theirs?.unlinked.includes(k(i))) onPurpose = true;
        write((b) => b.opened.add(k(i)));
        say(`${i.p} opens a wallet of its own`);
      }
      if (rnd(3)) await walletResult(h.deps, { v: 1, scopeId: scope, markId, outcome: 'has_wallet' });
    });
  };
  const add = async (i: Id): Promise<void> => {
    const can = (): boolean => i !== root && find(tip(), i, h.clock.now).status === 'own' && !tip().opened.has(k(i)) && !tip().accounts.get(k(root))?.members.some((m) => m.id.p === i.p);
    if (!can()) return;
    const epoch = tip().accounts.get(k(root))?.epoch ?? 0;
    const end = h.clock.now + (i === G ? HOUR : 10 * MIN);
    if (!(await passes('add', i, { joins: { provider: root.p, sub: root.s } }))) return;
    land(() => {
      const a = tip().accounts.get(k(root)) ?? { root, members: [], epoch: 0, unlinked: [] };
      if (h.clock.now >= end || a.epoch !== epoch || !can()) return say(`adding ${i.p} fails`);
      write((b) => b.accounts.set(k(root), { ...a, members: [...a.members, { id: i, from: h.clock.now + DAY }], epoch: epoch + 1 }));
      say(`${i.p} waits to join`);
    });
  };
  const remove = (i: Id): void => {
    const { status, account } = find(tip(), i, h.clock.now);
    if (status === 'own') return;
    write((b) => {
      const a = b.accounts.get(k(account!.root))!;
      b.accounts.set(k(a.root), { ...a, members: a.members.filter((m) => m.id !== i), epoch: a.epoch + 1, unlinked: status === 'member' ? [...a.unlinked, k(i)] : a.unlinked });
    });
    say(`${i.p} is ${status === 'member' ? 'removed' : 'cancelled'}`);
  };

  // ---- a person's day ----
  if (root.p !== 'passkey') await putMark(scope, k(root), { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
  // Somebody else's Google wallet, whose address nobody knows.
  if (seed % 4 === 0) await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1, no_address: 1 });
  await confirm(G.s, E.s, h.clock.now);
  for (let step = 0; step < 8; step++) {
    lag = 1000 + rnd(1001);
    down = unreadable && rnd(6) === 0;
    const [i, j] = rnd(2) ? [G, E] : [E, G];
    if (find(tip(), i, h.clock.now).status !== 'own' && rnd(2)) {
      // The race this file is about: gone from the wallet, in again at once, and the other method beside it.
      remove(i);
      await until(h.clock.now + rnd(400));
      const next = [() => login(i), () => (rnd(3) ? add(j) : login(j))];
      if (rnd(3) === 0) await Promise.all(next.map((f) => f()));
      else {
        for (const f of rnd(3) ? next : next.reverse()) {
          await f();
          await until(h.clock.now + rnd(500));
        }
      }
    } else await (rnd(3) ? add(i) : login(i));
    await until(h.clock.now + [400, 1600, 3000, 12_000, 11 * MIN, 61 * MIN, 25 * HOUR, 25 * HOUR][rnd(8)]!);
    const [g, e] = [walletOf(G), walletOf(E)];
    if (g && e && g !== e) return onPurpose ? null : [`seed ${seed}, ${root.p} wallet, complete ${complete}`, ...log];
  }
  return null;
}

it('600 random people add, cancel and remove sign-ins and come back at once: never two wallets for one address', { retry: 0, timeout: 60_000 }, async () => {
  const tally = new Map<string, number>();
  const two: string[][] = [];
  for (let seed = 1; seed <= 600; seed++) {
    const found = await person(seed, tally);
    if (found) two.push(found);
  }
  expect(two.sort((a, b) => a.length - b.length)[0] ?? [], `${two.length} people`).toEqual([]);
  // The run went where it should.
  for (const word of ['login unavailable', 'login first', 'login in_use', 'login link_pending', 'login google_unknown', 'add in_use', 'add joined', 'add has_wallet']) expect(tally.get(word) ?? 0, `${word} ${JSON.stringify([...tally])}`).toBeGreaterThan(0);
});
