// The atomic steps of the wallet check, statement by statement over the real migrations: what one database transaction
// lets through, alone and when two sign-ins arrive at the same moment (300 pairs, 200 replacements against a retry).
import { describe, expect, it } from 'vitest';
import { SQL, addressStatements, googleAccountsAt } from '../src/one-wallet.ts';
import { env } from './helpers.ts';
import { confirm, marksOf, newEmail, newGoogle, newMarkId, newScope, putMark } from './one-wallet-helpers.ts';

const NOW = 1_000_000_000_000;
const db = env.DB;
const google = (scope: string, sub: string, id: string, set = '') => db.prepare(SQL.WRITE_GOOGLE).bind(scope, sub, id, NOW, set, NOW + 1);
const email = (scope: string, sub: string, id: string, set = '', no = 0, joined = '') => db.prepare(SQL.WRITE_EMAIL).bind(scope, sub, id, NOW, set, NOW + 1, no, joined);
const drop = (scope: string, keys: string[], id: string) => db.prepare(SQL.DROP_OVER).bind(scope, JSON.stringify(keys), id);
const report = (scope: string, provider: string, sub: string, id: string) => db.prepare(SQL.WRITE_REPORT).bind(scope, provider, sub, id, NOW, NOW);
const changes = async (...s: D1PreparedStatement[]): Promise<number[]> => (await db.batch(s)).map((r) => r.meta.changes);

describe('one transaction decides', () => {
  it('email first, then Google at the address: refused; Google first, then email: refused', async () => {
    const s = newScope();
    const [g1, a1, g2, a2] = [newGoogle(), newEmail(), newGoogle(), newEmail()];
    await confirm(g1, a1, NOW);
    expect(await changes(email(s, a1, newMarkId()))).toEqual([1]);
    expect(await changes(google(s, g1, newMarkId()))).toEqual([0]);
    await confirm(g2, a2, NOW);
    expect(await changes(google(s, g2, newMarkId()))).toEqual([1]);
    expect(await changes(email(s, a2, newMarkId()))).toEqual([0]);
  });

  it('a Google account with no known address, or one last confirmed 15 minutes ago, is refused', async () => {
    const s = newScope();
    const [g, a] = [newGoogle(), newEmail()];
    expect(await changes(google(s, g, newMarkId()))).toEqual([0]);
    await confirm(g, a, NOW - 15 * 60_000);
    expect(await changes(google(s, g, newMarkId()))).toEqual([0]);
    await confirm(g, a, NOW - 15 * 60_000 + 1);
    expect(await changes(google(s, g, newMarkId()))).toEqual([1]);
  });

  it('a Google mark without an address: new email sign-ins of that scope are refused, not those of another; "No" passes; its address ends it', async () => {
    const s = newScope();
    const [g, a, b] = [newGoogle(), newEmail(), newEmail()];
    await changes(report(s, 'google', g, newMarkId()));
    expect((await marksOf(s)).map((m) => m.no_address)).toEqual([1]);
    expect(await changes(email(s, a, newMarkId()))).toEqual([0]);
    expect(await changes(email(newScope(), a, newMarkId()))).toEqual([1]);
    expect(await changes(email(s, a, newMarkId(), '', 1))).toEqual([1]);
    await confirm(g, b, NOW);
    expect(await changes(email(s, newEmail(), newMarkId()))).toEqual([1]);
    // And that address itself is now refused, "No" or not.
    expect(await changes(email(s, b, newMarkId(), '', 1))).toEqual([0]);
  });

  it('the Google wallet being joined never asks about itself; another one without an address still does', async () => {
    const s = newScope();
    const [g, other] = [newGoogle(), newGoogle()];
    await changes(report(s, 'google', g, newMarkId()));
    expect(await changes(email(s, newEmail(), newMarkId(), '', 0, `google:${g}`))).toEqual([1]);
    await changes(report(s, 'google', other, newMarkId()));
    expect(await changes(email(s, newEmail(), newMarkId(), '', 0, `google:${g}`))).toEqual([0]);
  });

  it('a login with a link writes both marks, its own first one never in the way of its second; one of two refused shows', async () => {
    const s = newScope();
    const [g, a] = [newGoogle(), newEmail()];
    await confirm(g, a, NOW);
    const old = await putMark(s, `email:${a}`, { at_ms: NOW, token_end_ms: NOW });
    const both = newMarkId();
    expect(await changes(google(s, g, both, `email:${a}/${old}`), email(s, a, both))).toEqual([1, 1]);
    const [g2, a2] = [newGoogle(), newEmail()];
    await confirm(g2, a2, NOW);
    const old2 = await putMark(s, `email:${a2}`, { at_ms: NOW, token_end_ms: NOW });
    await changes(report(s, 'google', g2, newMarkId()));
    const half = newMarkId();
    expect(await changes(google(s, g2, half, `email:${a2}/${old2}`), email(s, a2, half))).toEqual([1, 0]);
  });

  it('a replacement takes the old mark away in the same step; on another set it writes and removes nothing; a wallet’s mark is never removed', async () => {
    const s = newScope();
    const [g, a] = [newGoogle(), newEmail()];
    await confirm(g, a, NOW);
    const o1 = newMarkId();
    await changes(google(s, g, o1));
    const n1 = newMarkId();
    expect(await changes(email(s, a, n1, `google:${g}/wrong`), drop(s, [`google:${g}/${o1}`], n1))).toEqual([0, 0]);
    expect(await changes(email(s, a, n1, `google:${g}/${o1}`), drop(s, [`google:${g}/${o1}`], n1))).toEqual([1, 1]);
    // The owner of the old mark is now the one who is refused.
    expect(await changes(google(s, g, newMarkId()))).toEqual([0]);

    const [g2, a2] = [newGoogle(), newEmail()];
    await confirm(g2, a2, NOW);
    const p1 = newMarkId();
    await changes(google(s, g2, p1));
    await changes(db.prepare(SQL.RESULT_WALLET).bind(s, p1));
    const q = newMarkId();
    expect(await changes(email(s, a2, q, `google:${g2}/${p1}`), drop(s, [`google:${g2}/${p1}`], q))).toEqual([1, 0]);
    expect((await marksOf(s)).filter((m) => m.mark_id === p1).map((m) => m.has_wallet)).toEqual([1]);
  });

  it('the set is looked up again through the addresses inside the write: a second Google account at the address changes it', async () => {
    const s = newScope();
    const [g1, g2, a] = [newGoogle(), newGoogle(), newEmail()];
    await confirm(g1, a, NOW);
    const m1 = newMarkId();
    await changes(google(s, g1, m1));
    const m2 = newMarkId();
    await changes(google(s, g2, m2));
    // g2 has no address yet, so its mark was refused; once it has one it gets its own, and two Google accounts never stop each other.
    await confirm(g2, a, NOW);
    expect(await changes(google(s, g2, m2))).toEqual([1]);
    expect(await changes(email(s, a, newMarkId(), `google:${g1}/${m1}`))).toEqual([0]);
    const set = [`google:${g1}/${m1}`, `google:${g2}/${m2}`].sort().join(',');
    expect(await changes(email(s, a, newMarkId(), set))).toEqual([1]);
  });

  it('300 pairs of Google and email at the same moment, the address landing with them: always exactly one', { retry: 0 }, async () => {
    const s = newScope();
    let both = 0;
    let none = 0;
    for (let i = 0; i < 300; i += 25) {
      await Promise.all(
        Array.from({ length: 25 }, async () => {
          const [g, a] = [newGoogle(), newEmail()];
          const [[x], [y]] = await Promise.all([confirm(g, a, NOW).then(() => changes(google(s, g, newMarkId()))), changes(email(s, a, newMarkId()))]);
          if (x && y) both++;
          if (!x && !y) none++;
        }),
      );
    }
    expect({ both, none }).toEqual({ both: 0, none: 0 });
  });

  it('200 replacements against the owner’s own retry at the same moment: never both', { retry: 0 }, async () => {
    const s = newScope();
    let both = 0;
    let none = 0;
    for (let i = 0; i < 200; i += 20) {
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          const [g, a, old, next] = [newGoogle(), newEmail(), newMarkId(), newMarkId()];
          await confirm(g, a, NOW);
          await changes(google(s, g, old));
          const key = `google:${g}/${old}`;
          const [[x], [y]] = await Promise.all([changes(email(s, a, next, key), drop(s, [key], next)), changes(google(s, g, newMarkId()))]);
          if (x && y) both++;
          if (!x && !y) none++;
        }),
      );
    }
    expect({ both, none }).toEqual({ both: 0, none: 0 });
  });

  it('no step reads a whole table, and one attempt’s marks are found without reading the scope’s', async () => {
    const plan = async (sql: string, ...bind: unknown[]) => (await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...bind).all<{ detail: string }>()).results.map((r) => r.detail).join(' | ');
    const plans = {
      google: await plan(SQL.WRITE_GOOGLE, 's', 'g', 'm', NOW, '', NOW),
      email: await plan(SQL.WRITE_EMAIL, 's', 'e', 'm', NOW, '', NOW, 0, ''),
      emailUnknown: await plan(SQL.WRITE_EMAIL_UNKNOWN, 's', 'e', 'm', NOW, '', NOW, 0, ''),
      wallet: await plan(SQL.RESULT_WALLET, 's', 'm'),
      notSent: await plan(SQL.RESULT_NOT_SENT, 's', 'm'),
      drop: await plan(SQL.DROP_OVER, 's', '[]', 'm'),
      blocked: await plan(SQL.FIRST_BLOCKED, 's', '[]', NOW, NOW),
      unknown: await plan(SQL.COUNT_UNKNOWN, NOW, NOW),
    };
    expect(plans.unknown).toMatch(/wallet_marks_open \(at_ms>\? AND at_ms<\?\)/u);
    expect(plans.blocked).toMatch(/PRIMARY KEY \(scope_id=\? AND sign_in=\?\)/u);
    for (const [name, p] of Object.entries(plans)) expect(p, name).not.toMatch(/SCAN (?:wallet_marks|google_addresses|m|a)\b/u);
    for (const name of ['wallet', 'notSent', 'drop'] as const) expect(plans[name], name).toMatch(/SEARCH wallet_marks USING (?:COVERING )?INDEX wallet_marks_attempt \(scope_id=\? AND mark_id=\?\)/u);
  });
});

describe('addresses', () => {
  it('an older request landing later never makes an address look newer or older; every address of an account stays', async () => {
    const [g, a, b] = [newGoogle(), newEmail(), newEmail()];
    await confirm(g, a, NOW);
    await confirm(g, b, NOW + 5);
    await confirm(g, a, NOW - 5);
    const { results } = await db.prepare('SELECT email_sub, seen_ms FROM google_addresses WHERE google_sub = ?1 ORDER BY seen_ms').bind(g).all();
    expect(results).toEqual([{ email_sub: a, seen_ms: NOW }, { email_sub: b, seen_ms: NOW + 5 }]);
    expect(await googleAccountsAt(db, a)).toEqual([g]);
    expect(addressStatements(db, g, a, false, NOW)).toHaveLength(2);
  });

  it('the latest sighting says whether Google hosts the address, either way; an older one landing later doesn’t', async () => {
    const [g, a] = [newGoogle(), newEmail()];
    const hosted = () => db.prepare('SELECT hosted FROM google_addresses WHERE google_sub = ?1').bind(g).first<number>('hosted');
    for (const [at, says, then] of [[NOW, true, 1], [NOW - 1, false, 1], [NOW + 1, false, 0], [NOW, true, 0], [NOW + 1, true, 1]] as const) {
      await confirm(g, a, at, says);
      expect(await hosted(), `${at - NOW} ${says}`).toBe(then);
    }
  });

  it('the migration takes over what the match records know: one row per account and address, the latest time, hosted if any says so', async () => {
    const fill = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0007'))!.queries.find((q) => /INSERT INTO google_addresses/u.test(q))!;
    const [g, a] = [newGoogle(), newEmail()];
    for (const [scope, at, hosted] of [['s1', 5, 1], ['s2', 9, 0]] as const) await db.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, ?5, ?4)').bind(scope, a, g, at, hosted).run();
    await db.prepare(fill).run();
    expect((await db.prepare('SELECT * FROM google_addresses').all()).results).toEqual([{ google_sub: g, email_sub: a, hosted: 1, seen_ms: 9 }]);
  });
});
