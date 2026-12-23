// wallet-check, wallet-result and wallet-import as the API calls them: what stands against a new wallet, how the other
// sign-in is judged on NEAR, and what is written, kept and taken back in every case.
import { WALLET_CHECK_ANSWER_MS } from '@hana-id/console-core';
import { describe, expect, it, vi } from 'vitest';
import { ChainUnavailable, NearChain, standingsCalls } from '../src/chain.ts';
import { CLOCK_MARGIN_MS, MAX_NEAR_CALLS, directoryMarkId } from '../src/one-wallet.ts';
import { type GoogleAccount, GOOGLE_CLIENT, type Harness, env, harness, nonceFor, seedApp, sessionCommitment, uid } from './helpers.ts';
import { HOUR, MIN, api, ask, check, confirm, marksOf, names, newEmail, newGoogle, newMarkId, newScope, opened, putMark, refusal, request, result, subOf } from './one-wallet-helpers.ts';

/** A scope, a Google account and the email sign-in of the address Google confirmed for it a moment ago. */
async function pair(h: Harness) {
  const [scope, g, e] = [newScope(), newGoogle(), newEmail()];
  await confirm(g, e, h.clock.now);
  return { scope, g, e };
}
/** Both providers' final blocks are at this time. */
const blocksAt = (h: Harness, at: number): void => void (h.chain.finalMs = [at, at]);
const PASSKEY = 'ab'.repeat(32);

describe('a new wallet, where every wallet has a mark', () => {
  it('nothing at the address: one mark, nothing read on NEAR', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    const req = request(h, scope, ['google', g]);
    expect(await check(h, req)).toEqual(opened('first'));
    expect(await marksOf(scope)).toEqual([{ scope_id: scope, sign_in: `google:${g}`, mark_id: req.markId, how: 'check', at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR, has_wallet: 0, no_address: 0, blocked_ms: null }]);
    expect(await ask(h, scope, ['email', newEmail()])).toEqual(opened('first'));
    expect(h.chain.standingReads).toEqual([]);
    expect(h.chain.calls).toEqual([]);
  });

  it('the other method was just used: refused by name, and nothing of the refused attempt stays; the first method always works', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    expect(await ask(h, scope, ['google', g])).toEqual(opened('first'));
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('in_use', { method: 'google' }));
    expect(await names(scope)).toEqual([`google:${g}`]);
    expect(await ask(h, scope, ['google', g])).toEqual(opened('first'));
    // The other way round.
    const b = await pair(h);
    expect(await ask(h, b.scope, ['email', b.e])).toEqual(opened('first'));
    expect(await ask(h, b.scope, ['google', b.g])).toEqual(refusal('in_use', { method: 'email' }));
  });

  it('another scope has its own marks', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await ask(h, scope, ['google', g]);
    expect(await ask(h, newScope(), ['email', e])).toEqual(opened('first'));
  });

  it('Google and email at the same moment through the route: never both', { retry: 0 }, async () => {
    const h = await harness();
    for (let i = 0; i < 20; i++) {
      const { scope, g, e } = await pair(h);
      const both = await Promise.all([ask(h, scope, ['google', g]), ask(h, scope, ['email', e])]);
      expect(both.map((a) => a.result).sort()).toEqual(['open', 'refused']);
    }
  });
});

describe('how a login ended', () => {
  it('the wallet exists, though its key step failed: the mark stays and says so; the other method gets the wallet’s refusal', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    const req = request(h, scope, ['google', g]);
    await check(h, req);
    h.chain.open(scope, 'google', g);
    expect(await result(h, scope, req.markId, 'has_wallet')).toBe(204);
    expect((await marksOf(scope)).map((m) => m.has_wallet)).toEqual([1]);
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('has_wallet', { method: 'google' }));
  });

  it('refused by the contract, or unknown: nothing is reported, so the mark stays; not sent: only that attempt’s mark goes', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    const [first, second] = [request(h, scope, ['google', g]), request(h, scope, ['google', g])];
    await check(h, first);
    await check(h, second);
    expect(await ask(h, scope, ['email', e])).toMatchObject({ reason: 'in_use' });
    expect(await result(h, scope, second.markId, 'not_sent')).toBe(204);
    expect((await marksOf(scope)).map((m) => m.mark_id)).toEqual([first.markId]);
    expect(await ask(h, scope, ['email', e])).toMatchObject({ reason: 'in_use' });
    // The same id in another scope is another attempt.
    await result(h, newScope(), first.markId, 'not_sent');
    expect(await marksOf(scope)).toHaveLength(1);
    await result(h, scope, first.markId, 'not_sent');
    expect(await ask(h, scope, ['email', e])).toEqual(opened('first'));
  });

  it('"not sent" never removes a mark that has a wallet, nor one from the list or the directory', async () => {
    const h = await harness();
    const scope = newScope();
    for (const how of ['check', 'report', 'list', 'directory'] as const) {
      for (const has_wallet of [0, 1]) {
        const id = await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 1, how, has_wallet });
        await result(h, scope, id, 'not_sent');
        const left = (await marksOf(scope)).some((m) => m.mark_id === id);
        expect(left, `${how} ${has_wallet}`).toBe(has_wallet === 1 || how === 'list' || how === 'directory');
      }
    }
  });
});

describe('a mark whose result NEAR never told us', () => {
  /** Google was used once; its token ended a minute ago by our clock. */
  const ended = async (h: Harness) => {
    const p = await pair(h);
    const end = h.clock.now - MIN;
    const id = await putMark(p.scope, `google:${p.g}`, { at_ms: h.clock.now - 61 * MIN, token_end_ms: end });
    return { ...p, end, id };
  };

  it('both providers’ final blocks are past the token’s end and show nothing: replaced, and the old mark is gone', async () => {
    const h = await harness();
    const { scope, g, e, end } = await ended(h);
    blocksAt(h, end + 1);
    expect(await ask(h, scope, ['email', e])).toEqual(opened('replaced'));
    expect(h.chain.standingReads).toEqual([{ signIns: [`email:${e}`, `google:${g}`], atBlock: true }]);
    expect(await names(scope)).toEqual([`email:${e}`]);
    // The first method now meets the new one's mark.
    await confirm(g, e, h.clock.now);
    expect(await ask(h, scope, ['google', g])).toEqual(refusal('in_use', { method: 'email' }));
  });

  it('ended by our clock but not by the blocks’ time, not past it on both providers, or exactly at it: no replacement', async () => {
    const h = await harness();
    const { scope, e, end, id } = await ended(h);
    for (const at of [[end - 1, end - 1], [end + 1, end - 1], [end - 1, end + 1], [end, end]] as [number, number][]) {
      h.chain.finalMs = at;
      expect(await ask(h, scope, ['email', e]), String(at)).toMatchObject({ reason: 'in_use', method: 'google' });
      expect((await marksOf(scope)).map((m) => m.mark_id)).toEqual([id]);
    }
  });

  it('not ended by our clock: in use, whatever the blocks say, and no block is asked for', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + 1 });
    blocksAt(h, h.clock.now + HOUR);
    expect(await ask(h, scope, ['email', e])).toMatchObject({ reason: 'in_use' });
    expect(h.chain.standingReads.map((r) => r.atBlock)).toEqual([false]);
  });

  it('one of its attempts has ended, another hasn’t: no replacement', async () => {
    const h = await harness();
    const { scope, g, e } = await ended(h);
    await putMark(scope, `google:${g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    blocksAt(h, h.clock.now + 2 * HOUR);
    expect(await ask(h, scope, ['email', e])).toMatchObject({ reason: 'in_use' });
    expect(await marksOf(scope)).toHaveLength(2);
  });

  it('waiting to be linked, or an account with members: no replacement, though its token has ended', async () => {
    const h = await harness();
    const a = await ended(h);
    blocksAt(h, h.clock.now + HOUR);
    h.chain.link(a.scope, ['passkey', PASSKEY], ['google', a.g], false);
    expect(await ask(h, a.scope, ['email', a.e])).toEqual(refusal('link_pending'));
    const b = await ended(h);
    h.chain.link(b.scope, ['google', b.g], ['passkey', PASSKEY]);
    expect(await ask(h, b.scope, ['email', b.e])).toEqual(refusal('has_wallet', { method: 'google' }));
    for (const s of [a, b]) expect(await names(s.scope)).toEqual([`google:${s.g}`]);
  });

  it('an account record left by a cancelled link, never a wallet: in use until its token has ended for certain, then as empty as no record; its mark stays', async () => {
    const h = await harness();
    for (const complete of [true, false]) {
      const { scope, g, e, end, id } = await ended(h);
      h.chain.link(scope, ['google', g], ['passkey', PASSKEY], false);
      h.chain.unlink(scope, ['google', g], ['passkey', PASSKEY]);
      blocksAt(h, end);
      expect(await ask(h, scope, ['email', e], { complete })).toMatchObject(refusal('in_use', { method: 'google' }));
      blocksAt(h, end + 1);
      const first = request(h, scope, ['email', e], { complete });
      expect(await check(h, first)).toEqual(opened('replaced'));
      expect((await marksOf(scope)).map((m) => m.mark_id).sort()).toEqual([id, first.markId].sort());
      // That login was never sent. The next one gets the same answer, in a scope that isn't complete too.
      await result(h, scope, first.markId, 'not_sent');
      expect(await ask(h, scope, ['email', e], { complete })).toEqual(opened('replaced'));
      // A wallet opened from that account after all is seen as ever.
      h.chain.open(scope, 'google', g);
      expect(await ask(h, scope, ['email', newEmail()], { complete })).toEqual(opened('first'));
      await result(h, scope, (await marksOf(scope)).find((m) => m.sign_in === `email:${e}`)!.mark_id, 'not_sent');
      expect(await ask(h, scope, ['email', e], { complete })).toEqual(refusal('has_wallet', { method: 'google' }));
    }
  });

  it('the first method is used again between the judgement and the write: the replacement is refused and removes nothing', async () => {
    const h = await harness();
    const { scope, g, e, end } = await ended(h);
    blocksAt(h, end + 1);
    let again = '';
    h.chain.duringStandings = async () => {
      h.chain.duringStandings = null;
      again = await putMark(scope, `google:${g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    };
    expect(await ask(h, scope, ['email', e])).toMatchObject({ result: 'refused', reason: 'in_use' });
    const left = await marksOf(scope);
    expect(left.map((m) => m.sign_in)).toEqual([`google:${g}`, `google:${g}`]);
    expect(left.some((m) => m.mark_id === again)).toBe(true);
  });

  it('the marks change at every judgement: judged twice at most, then no certain answer', async () => {
    const h = await harness();
    const { scope, g, e, end } = await ended(h);
    blocksAt(h, end + 1);
    h.chain.duringStandings = async () => void (await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: end }));
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('unavailable'));
    expect(h.chain.standingReads).toHaveLength(2);
    expect((await names(scope)).includes(`email:${e}`)).toBe(false);
  });

  it('counted as one person held up: only once, and only when the mark is more than 2 minutes old', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await ask(h, scope, ['google', g]);
    h.clock.now += 2 * MIN;
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('in_use', { method: 'google' }));
    h.clock.now += 1;
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('in_use', { method: 'google', person: true }));
    expect((await marksOf(scope))[0]!.blocked_ms).toBe(h.clock.now);
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('in_use', { method: 'google' }));
  });
});

describe('the address', () => {
  it('changed at Google: both the old and the new one lead to the same mark', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await ask(h, scope, ['google', g]);
    const now = newEmail();
    await confirm(g, now, h.clock.now + 1);
    for (const at of [e, now]) expect(await ask(h, scope, ['email', at])).toMatchObject({ reason: 'in_use', method: 'google' });
  });

  it('learned only later, by a returning person’s background match: email at that address then finds the wallet', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc: GoogleAccount = { sub: newGoogle(), email: `late${uid()}@gmail.com` };
    h.chain.open(app.scope, 'google', acc.sub);
    await putMark(app.scope, `google:${acc.sub}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const e = await subOf(h, acc.email);
    const c = sessionCommitment(app.scope, h.clock.now);
    const body = { pk: app.pk, accessToken: h.google.accessToken(acc, GOOGLE_CLIENT), googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)), commitment: c.json, link: false };
    expect((await h.call('/v1/email/google-match', body)).status).toBe(200);
    expect(await ask(h, app.scope, ['email', e])).toEqual(refusal('has_wallet', { method: 'google' }));
  });

  it('on its way when the check starts: waited for; never there: no_address after about a second, nothing written', async () => {
    const h = await harness();
    const [scope, g, e] = [newScope(), newGoogle(), newEmail()];
    const [answer] = await Promise.all([ask(h, scope, ['google', g]), new Promise((r) => setTimeout(r, 300)).then(() => confirm(g, e, h.clock.now))]);
    expect(answer).toEqual(opened('first'));
    const from = Date.now();
    const other = newScope();
    expect(await ask(h, other, ['google', newGoogle()])).toEqual(refusal('no_address'));
    expect(Date.now() - from).toBeGreaterThan(900);
    expect(Date.now() - from).toBeLessThan(1800);
    expect(await marksOf(other)).toEqual([]);
  });

  it('a Google wallet with no known address: a new email person is asked once; "No" passes, but not against a real match', async () => {
    const h = await harness();
    const scope = newScope();
    const g = newGoogle();
    await ask(h, scope, ['google', g], { mode: 'report' });
    const e = newEmail();
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('google_unknown'));
    expect(await names(scope)).toEqual([`google:${g}`]);
    expect(await ask(h, scope, ['email', e], { noGoogleHere: true })).toEqual(opened('first'));
    // That Google person signs in again, so the address is known: nobody else is asked.
    const theirs = newEmail();
    await confirm(g, theirs, h.clock.now);
    expect(await ask(h, scope, ['email', newEmail()])).toEqual(opened('first'));
    expect(await ask(h, scope, ['email', theirs], { noGoogleHere: true })).toMatchObject({ reason: 'in_use', method: 'google' });
  });

  it('a Google wallet without a known address adds email: not asked about itself; another such Google wallet still asks', async () => {
    const h = await harness();
    const scope = newScope();
    const g = newGoogle();
    h.chain.open(scope, 'google', g);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1, no_address: 1 });
    const joins = { provider: 'google', sub: g } as const;
    for (const complete of [true, false]) expect(await ask(h, scope, ['email', newEmail()], { joins, complete })).toEqual(opened('first'));
    // Without the link the same address is asked.
    expect(await ask(h, scope, ['email', newEmail()])).toEqual(refusal('google_unknown'));
    await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1, no_address: 1 });
    expect(await ask(h, scope, ['email', newEmail()], { joins })).toEqual(refusal('google_unknown'));
    expect(await ask(h, scope, ['email', newEmail()], { joins, noGoogleHere: true })).toEqual(opened('first'));
  });

  describe('a login that joins the wallet its own email sign-in has: no new wallet opens, so nobody is asked', () => {
    /** Somebody's Google wallet without a known address, and a Google sign-in that joins this email sign-in. */
    async function joining(h: Harness) {
      const { scope, g, e } = await pair(h);
      await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1, no_address: 1 });
      return { scope, g, e, both: [['google', g], ['email', e]] as ['google' | 'email', string][], joins: { provider: 'email', sub: e } as const };
    }

    it('NEAR shows that wallet: passed, whether or not it was read for the judgement already', async () => {
      const h = await harness();
      for (const [complete, marked] of [[true, false], [true, true], [false, false]] as const) {
        const { scope, e, both, joins } = await joining(h);
        h.chain.open(scope, 'email', e);
        if (marked) await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
        const before = h.chain.standingReads.length;
        expect(await ask(h, scope, both, { joins, complete }), `${complete} ${marked}`).toMatchObject({ result: 'open', marked: true });
        expect(h.chain.standingReads.length - before).toBe(1);
      }
    });

    it('no wallet of its own on NEAR: asked, though a mark says "has a wallet" (it was in another one’s account and removed since)', async () => {
      const h = await harness();
      const { scope, e, both, joins } = await joining(h);
      expect(await ask(h, scope, both, { joins })).toEqual(refusal('google_unknown'));
      await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
      for (const complete of [true, false]) expect(await ask(h, scope, both, { joins, complete })).toEqual(refusal('google_unknown'));
      expect((await names(scope)).filter((n) => n.startsWith('google:'))).toHaveLength(1);
      expect(await ask(h, scope, both, { joins, noGoogleHere: true })).toMatchObject({ result: 'open' });
    });

    it('NEAR can’t be read, the providers disagree, or the answer is about another identity: no certain answer', async () => {
      const h = await harness();
      const { scope, e, both, joins } = await joining(h);
      h.chain.open(scope, 'email', e);
      h.chain.failViews = true;
      expect(await ask(h, scope, both, { joins })).toEqual(refusal('unavailable'));
      h.chain.failViews = false;
      h.chain.disagree = true;
      expect(await ask(h, scope, both, { joins })).toEqual(refusal('unavailable'));
      h.chain.disagree = false;
      const identity = h.chain.identity.bind(h.chain);
      h.chain.identity = async (...a) => ({ ...(await identity(...a)), key: 'cd'.repeat(32) });
      expect(await ask(h, scope, both, { joins })).toEqual(refusal('unavailable'));
    });

    it('joining anything else still asks: the Google sign-in’s own account, or a passkey’s new one', async () => {
      const h = await harness();
      const { scope, g, e, both } = await joining(h);
      h.chain.open(scope, 'google', g);
      expect(await ask(h, scope, both, { joins: { provider: 'google', sub: g } })).toEqual(refusal('google_unknown'));
      expect(await ask(h, scope, ['email', e], { joins: { provider: 'passkey', sub: PASSKEY } })).toEqual(refusal('google_unknown'));
    });

    it('and what stands against the address still refuses: another Google account just used there', async () => {
      const h = await harness();
      const { scope, e, both, joins } = await joining(h);
      h.chain.open(scope, 'email', e);
      const third = newGoogle();
      await confirm(third, e, h.clock.now);
      await putMark(scope, `google:${third}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      expect(await ask(h, scope, both, { joins })).toEqual(refusal('in_use', { method: 'google' }));
    });
  });
});

describe('links and removals', () => {
  it('a link covers one Google wallet while another one stands at the address: refused; alone: joined, the wallet’s mark stays', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'google', g);
    const id = await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const joins = { provider: 'google', sub: g } as const;
    expect(await ask(h, scope, ['email', e], { joins })).toEqual(opened('joined'));
    const second = newGoogle();
    await confirm(second, e, h.clock.now);
    h.chain.open(scope, 'google', second);
    await putMark(scope, `google:${second}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], { joins })).toEqual(refusal('has_wallet', { method: 'google' }));
    expect((await marksOf(scope)).some((m) => m.mark_id === id)).toBe(true);
  });

  it('a passkey wallet’s email backup whose address has a Google wallet: refused; if that Google account is in the same wallet: joined', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const joins = { provider: 'passkey', sub: PASSKEY } as const;
    h.chain.open(scope, 'google', g);
    expect(await ask(h, scope, ['email', e], { joins })).toEqual(refusal('has_wallet', { method: 'google' }));
    const b = await pair(h);
    await putMark(b.scope, `google:${b.g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.link(b.scope, ['passkey', PASSKEY], ['google', b.g]);
    blocksAt(h, h.clock.now - 1500);
    expect(await ask(h, b.scope, ['email', b.e], { joins })).toEqual(opened('joined'));
    // Without the link: the wallet was made with a passkey, and the answer says so.
    expect(await ask(h, b.scope, ['email', b.e])).toEqual(refusal('has_wallet', { method: 'google', root: 'passkey' }));
  });

  it('a login that carries its link writes both marks; its own earlier tries don’t stop it, a third sign-in does', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'email', e);
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    await putMark(scope, `google:${g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    const joins = { provider: 'email', sub: e } as const;
    const req = request(h, scope, [['google', g], ['email', e]], { joins });
    expect(await check(h, req)).toEqual(opened('joined'));
    expect((await marksOf(scope)).filter((m) => m.mark_id === req.markId).map((m) => m.sign_in)).toEqual([`email:${e}`, `google:${g}`]);
    const third = newGoogle();
    await confirm(third, e, h.clock.now);
    await putMark(scope, `google:${third}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    const next = request(h, scope, [['google', g], ['email', e]], { joins });
    expect(await check(h, next)).toMatchObject({ reason: 'in_use', method: 'google' });
    expect((await marksOf(scope)).some((m) => m.mark_id === next.markId)).toBe(false);
  });

  it('a login with a link where only one of its two marks could be written: refused, and that one is taken back', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'email', e);
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const third = newGoogle();
    await confirm(third, e, h.clock.now);
    // Used between the judgement and the write: against the email sign-in only, so the Google mark alone goes in.
    h.chain.duringStandings = async () => {
      h.chain.duringStandings = null;
      await putMark(scope, `google:${third}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    };
    const req = request(h, scope, [['google', g], ['email', e]], { joins: { provider: 'email', sub: e } });
    expect(await check(h, req)).toEqual(refusal('in_use', { method: 'google' }));
    expect(await names(scope)).toEqual([`email:${e}`, `google:${third}`]);
  });

  it('removed on purpose: opens its own wallet, written on the judged marks; the other wallet’s mark stays', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'google', g);
    h.chain.link(scope, ['google', g], ['email', e]);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], { unread: true })).toEqual(opened('joined'));
    h.chain.unlink(scope, ['google', g], ['email', e]);
    expect(await ask(h, scope, ['email', e])).toEqual(opened('anyway'));
    expect(await names(scope)).toEqual([`email:${e}`, `email:${e}`, `google:${g}`]);
    // Two at once on the same judged marks: the write still looks them up, so a mark that came in between stops it.
    const b = await pair(h);
    h.chain.open(b.scope, 'google', b.g);
    h.chain.link(b.scope, ['google', b.g], ['email', b.e]);
    h.chain.unlink(b.scope, ['google', b.g], ['email', b.e]);
    await putMark(b.scope, `google:${b.g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.duringStandings = async () => void (await putMark(b.scope, `google:${b.g}`, { at_ms: 1, token_end_ms: 1 }));
    expect(await ask(h, b.scope, ['email', b.e])).toEqual(refusal('unavailable'));
  });

  it('an address that changed hands: the former owner’s email wallet stops the new Google owner; a former Google wallet doesn’t', async () => {
    const h = await harness();
    const { scope, g: former, e } = await pair(h);
    const next = newGoogle();
    await confirm(next, e, h.clock.now);
    h.chain.open(scope, 'google', former);
    await putMark(scope, `google:${former}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['google', next])).toEqual(opened('first'));
    const other = newScope();
    h.chain.open(other, 'email', e);
    await putMark(other, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, other, ['google', next])).toEqual(refusal('has_wallet', { method: 'email' }));
  });
});

describe('a sign-in being added to a wallet (`/v1/link`: one mark, and the account it joins)', () => {
  /** A Google wallet, and an email sign-in to add to it whose address another Google account has shown. */
  const adding = async (h: Harness) => {
    const { scope, g: other, e } = await pair(h);
    const wallet = newGoogle();
    await confirm(wallet, newEmail(), h.clock.now);
    h.chain.open(scope, 'google', wallet);
    await putMark(scope, `google:${wallet}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
    return { scope, other, e, wallet, joins: { joins: { provider: 'google' as const, sub: wallet } } };
  };

  it('while the address’s other method signs in at the same moment: never both, whichever comes first', { retry: 0 }, async () => {
    const h = await harness();
    for (let i = 0; i < 20; i++) {
      const { scope, other, e, joins } = await adding(h);
      const add = () => ask(h, scope, ['email', e], joins);
      const login = () => ask(h, scope, ['google', other]);
      const both = await Promise.all(i % 2 ? [add(), login()] : [login(), add()]);
      expect(both.filter((a) => a.result === 'open').length, JSON.stringify(both)).toBeLessThanOrEqual(1);
      expect(await marksOf(scope)).toHaveLength(1 + both.filter((a) => a.result === 'open').length);
      // One after the other from here on, so somebody always gets in.
      if (both.every((a) => a.result === 'refused')) expect((await login()).result).toBe('open');
    }
  });

  it('two wallets add the two methods of one address at once: never both', { retry: 0 }, async () => {
    const h = await harness();
    for (let i = 0; i < 20; i++) {
      const { scope, other, e, joins } = await adding(h);
      const second = newEmail();
      h.chain.open(scope, 'email', second);
      const both = await Promise.all([ask(h, scope, ['email', e], joins), ask(h, scope, ['google', other], { joins: { provider: 'email', sub: second } })]);
      expect(both.filter((a) => a.result === 'open').length, JSON.stringify(both)).toBeLessThanOrEqual(1);
    }
  });

  it('a waiting link keeps the other method out for as long as it waits; cancelled, the other method opens once the token has ended', async () => {
    const h = await harness();
    for (const complete of [true, false]) {
      const { scope, other, e, wallet, joins } = await adding(h);
      const google = () => ask(h, scope, ['google', other], { complete });
      expect(await ask(h, scope, ['email', e], { ...joins, complete })).toMatchObject({ result: 'open', marked: true });
      const end = h.clock.now + 10 * MIN;
      blocksAt(h, h.clock.now);
      // Sent, not on NEAR yet.
      expect(await google()).toMatchObject(refusal('in_use', { method: 'email' }));
      h.chain.link(scope, ['google', wallet], ['email', e], false);
      expect(await google()).toEqual(refusal('link_pending'));
      h.clock.now = end + HOUR;
      await confirm(other, e, h.clock.now);
      blocksAt(h, h.clock.now);
      expect(await google()).toEqual(refusal('link_pending'));
      // Cancelled within the token's life and after it.
      h.chain.unlink(scope, ['google', wallet], ['email', e]);
      blocksAt(h, end);
      expect(await google()).toMatchObject(refusal('in_use', { method: 'email' }));
      blocksAt(h, end + 1);
      expect(await google()).toEqual(opened('replaced'));
      // The email sign-in then meets the new wallet, and doesn't open a second one.
      h.chain.open(scope, 'google', other);
      expect(await ask(h, scope, ['email', e], { complete })).toEqual(refusal('has_wallet', { method: 'google' }));
    }
  });

  it('once it has started, the other method is told where the wallet is', async () => {
    const h = await harness();
    const { scope, other, e, wallet, joins } = await adding(h);
    await ask(h, scope, ['email', e], joins);
    h.chain.link(scope, ['google', wallet], ['email', e]);
    expect(await ask(h, scope, ['google', other])).toEqual(refusal('has_wallet', { method: 'email' }));
  });

  it('why the account must have a wallet: added before that, nothing says the account’s own sign-in was used, and a second wallet passes', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    const b = newEmail();
    expect(await ask(h, scope, ['email', b], { joins: { provider: 'google', sub: g } })).toMatchObject({ result: 'open' });
    h.chain.link(scope, ['google', g], ['email', b], false);
    expect(await ask(h, scope, ['email', e])).toEqual(opened('first'));
    // With a mark of the account's own sign-in (what the API leaves while the check doesn't decide) it is seen.
    const t = await pair(h);
    await putMark(t.scope, `google:${t.g}`, { how: 'list', at_ms: 1, token_end_ms: 2 });
    h.chain.link(t.scope, ['google', t.g], ['email', newEmail()], false);
    blocksAt(h, h.clock.now);
    expect(await ask(h, t.scope, ['email', t.e])).toEqual(refusal('has_wallet', { method: 'google' }));
  });
});

describe('Google and email of one address, both added to one wallet', () => {
  type Who = ['google' | 'email', string];
  const ROOT: [string, string] = ['passkey', PASSKEY];
  const INTO = { joins: { provider: 'passkey' as const, sub: PASSKEY } };
  /** A passkey wallet; `first` was added through the check and waits, a few seconds ago. */
  const waiting = async (h: Harness, swap: boolean) => {
    const { scope, g, e } = await pair(h);
    const [first, second]: [Who, Who] = swap ? [['email', e], ['google', g]] : [['google', g], ['email', e]];
    h.chain.open(scope, ...ROOT);
    expect(await ask(h, scope, first, INTO)).toMatchObject({ result: 'open' });
    h.chain.link(scope, ROOT, first, false);
    h.clock.now += 10_000;
    blocksAt(h, h.clock.now - 1500);
    return { scope, g, e, first, second };
  };
  const later = async (h: Harness, s: { g: string; e: string }, by: number) => {
    h.clock.now += by;
    await confirm(s.g, s.e, h.clock.now);
    blocksAt(h, h.clock.now);
  };

  it('the second goes in while the first still waits; neither can open a wallet of its own, waiting or started', async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      for (const complete of [true, false]) {
        const s = await waiting(h, swap);
        expect(await ask(h, s.scope, s.second, { ...INTO, complete }), `${swap} ${complete}`).toEqual(opened('joined'));
        h.chain.link(s.scope, ROOT, s.second, false);
        for (const who of [s.first, s.second]) expect(await ask(h, s.scope, who, { complete })).toEqual(refusal('link_pending'));
      }
    }
  });

  it('into another account it stays refused, and so does a login of its own', async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      const s = await waiting(h, swap);
      const other = 'cd'.repeat(32);
      h.chain.open(s.scope, 'passkey', other);
      expect(await ask(h, s.scope, s.second, { joins: { provider: 'passkey', sub: other } })).toEqual(refusal('link_pending'));
      expect(await ask(h, s.scope, s.second)).toEqual(refusal('link_pending'));
    }
  });

  it('either link cancelled, before or after the other was added, at once or after its token ended: the cancelled one never opens a wallet beside the other', async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      for (const cancel of ['first', 'second'] as const) {
        for (const wait of [10_000, 2 * HOUR]) {
          for (const starts of [false, true]) {
            const s = await waiting(h, swap);
            expect(await ask(h, s.scope, s.second, INTO)).toMatchObject({ result: 'open' });
            h.chain.link(s.scope, ROOT, s.second, false);
            await later(h, s, wait);
            h.chain.unlink(s.scope, ROOT, s[cancel]);
            // cancel_link, unlike an unlink, remembers nothing on the account.
            h.chain.accounts.get(h.chain.ik(s.scope, ...ROOT))!.unlinked = [];
            const gone = s[cancel];
            const stays = cancel === 'first' ? s.second : s.first;
            const say = `${swap} ${cancel} ${wait} ${starts}`;
            expect(await ask(h, s.scope, gone), say).toEqual(refusal('link_pending'));
            if (starts) {
              // The other link has started.
              h.chain.accounts.get(h.chain.ik(s.scope, ...ROOT))!.members.forEach((m) => (m.active = true));
              expect(await ask(h, s.scope, gone), say).toMatchObject({ reason: 'has_wallet', method: stays[0], root: 'passkey' });
            }
            // It may come back into the same wallet.
            expect(await ask(h, s.scope, gone, INTO), say).toMatchObject({ result: 'open', how: 'joined' });
          }
        }
      }
    }
  });

  it('both cancelled: one of the two opens a wallet once the other’s token has ended, never both', { retry: 0 }, async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      const s = await waiting(h, swap);
      await ask(h, s.scope, s.second, INTO);
      h.chain.link(s.scope, ROOT, s.second, false);
      for (const who of [s.first, s.second]) h.chain.unlink(s.scope, ROOT, who);
      for (const who of [s.first, s.second]) expect(await ask(h, s.scope, who)).toMatchObject({ reason: 'in_use' });
      await later(h, s, 2 * HOUR);
      const both = await Promise.all([ask(h, s.scope, s.first), ask(h, s.scope, s.second)]);
      expect(both.filter((a) => a.result === 'open').length, JSON.stringify(both)).toBeLessThanOrEqual(1);
      if (both.every((a) => a.result === 'refused')) expect(await ask(h, s.scope, s.first)).toMatchObject({ result: 'open' });
    }
  });

  it('a login of the first one is under way (cancelled a moment ago, the final block still shows it waiting; or sent before its link): refused until every token has ended', async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      for (const before of [false, true]) {
        const s = await waiting(h, swap);
        const [linkMark] = await marksOf(s.scope);
        await putMark(s.scope, `${s.first[0]}:${s.first[1]}`, { at_ms: before ? linkMark!.at_ms - 60_000 : h.clock.now - 500, token_end_ms: h.clock.now + 30 * MIN });
        expect(await ask(h, s.scope, s.second, INTO)).toMatchObject(refusal('in_use', { method: s.first[0] }));
        // Past both tokens by our clock only, then by the blocks too.
        await later(h, s, 2 * HOUR);
        blocksAt(h, h.clock.now - 2 * HOUR);
        expect(await ask(h, s.scope, s.second, INTO)).toMatchObject({ reason: 'in_use' });
        blocksAt(h, h.clock.now);
        expect(await ask(h, s.scope, s.second, INTO)).toEqual(opened('joined'));
      }
    }
  });

  it('one mark, newer than the final block: it may be a login’s, so no; with a later block it is the link’s', async () => {
    const h = await harness();
    const s = await waiting(h, false);
    const [mark] = await marksOf(s.scope);
    // Past the mark by more than the two clocks may differ, on both providers.
    const clear = mark!.at_ms + CLOCK_MARGIN_MS;
    blocksAt(h, clear);
    expect(await ask(h, s.scope, s.second, INTO)).toMatchObject({ reason: 'in_use' });
    h.chain.finalMs = [clear + 1, clear];
    expect(await ask(h, s.scope, s.second, INTO)).toMatchObject({ reason: 'in_use' });
    blocksAt(h, clear + 1);
    expect(await ask(h, s.scope, s.second, INTO)).toEqual(opened('joined'));
  });
});

describe('an account without a wallet, whose added sign-in still waits', () => {
  it('its own sign-in opens the wallet; the added one can’t, also not once its link is cancelled', async () => {
    const h = await harness();
    for (const swap of [false, true]) {
      const { scope, g, e } = await pair(h);
      const [root, member]: ['google' | 'email', string][] = swap ? [['google', g], ['email', e]] : [['email', e], ['google', g]];
      // Added while the check didn't decide: the API lists both sides.
      for (const [p, sub] of [root!, member!]) await putMark(scope, `${p}:${sub}`, { how: 'list', at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      h.chain.link(scope, root!, member!, false);
      h.clock.now += 10_000;
      blocksAt(h, h.clock.now - 1500);
      expect(await ask(h, scope, member!)).toEqual(refusal('link_pending'));
      expect(await ask(h, scope, root!)).toEqual(opened('joined'));
      h.chain.unlink(scope, root!, member!);
      h.chain.accounts.get(h.chain.ik(scope, ...root!))!.unlinked = [];
      expect(await ask(h, scope, member!)).toMatchObject(refusal('in_use', { method: root![0] }));
      h.chain.open(scope, ...root!);
      expect(await ask(h, scope, member!)).toEqual(refusal('has_wallet', { method: root![0] }));
    }
  });
});

describe('a sign-in removed from a wallet a moment ago: the final block still shows it in there', () => {
  type Who = ['google' | 'email', string];
  const ROOT: [string, string] = ['passkey', PASSKEY];
  const INTO = { joins: { provider: 'passkey' as const, sub: PASSKEY } };
  /** A passkey wallet with an active `one`; `two` is the other sign-in of the address. Marks are old, blocks 1.5 s behind. */
  const joined = async (h: Harness, swap: boolean) => {
    const { scope, g, e } = await pair(h);
    const [one, two]: [Who, Who] = swap ? [['email', e], ['google', g]] : [['google', g], ['email', e]];
    h.chain.open(scope, ...ROOT);
    h.chain.link(scope, ROOT, one);
    await putMark(scope, `${one[0]}:${one[1]}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
    blocksAt(h, h.clock.now - 1500);
    return { scope, g, e, one, two };
  };
  const caughtUp = async (h: Harness, s: Awaited<ReturnType<typeof joined>>) => {
    h.chain.unlink(s.scope, ROOT, s.one);
    h.clock.now += 5000;
    await confirm(s.g, s.e, h.clock.now);
    blocksAt(h, h.clock.now - 1500);
  };
  const each = [false, true].flatMap((complete) => [false, true].map((swap) => ({ complete, swap })));

  it('it signs in, and nothing stands against it: no certain answer while NEAR and the API differ, in two seconds its own wallet', async () => {
    const h = await harness();
    for (const { complete, swap } of each) {
      const s = await joined(h, swap);
      // The address's other sign-in was used a moment ago and may be opening a wallet: that is why it must not pass unseen.
      await putMark(s.scope, `${s.two[0]}:${s.two[1]}`, { at_ms: h.clock.now - 200, token_end_ms: h.clock.now + HOUR });
      expect(await ask(h, s.scope, s.one, { complete })).toEqual(refusal('unavailable'));
      expect(await marksOf(s.scope)).toHaveLength(2);
      await caughtUp(h, s);
      expect(await ask(h, s.scope, s.one, { complete })).toMatchObject(refusal('in_use', { method: s.two[0] }));
    }
    const s = await joined(h, false);
    expect(await ask(h, s.scope, s.one, { complete: false })).toEqual(refusal('unavailable'));
    await caughtUp(h, s);
    expect(await ask(h, s.scope, s.one, { complete: false })).toEqual(opened('first'));
  });

  it('it signs in, and the other method is added to the old wallet: refused until the block is later than that login, then told where the wallet is', async () => {
    const h = await harness();
    for (const { complete, swap } of each) {
      const s = await joined(h, swap);
      // The API saw the removal, and no mark stood against it (or, unread, NEAR said "member"): its login goes out.
      await putMark(s.scope, `${s.one[0]}:${s.one[1]}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      expect(await ask(h, s.scope, s.two, { ...INTO, complete })).toMatchObject(refusal('in_use', { method: s.one[0] }));
      await caughtUp(h, s);
      expect(await ask(h, s.scope, s.two, { ...INTO, complete })).toMatchObject(refusal('in_use', { method: s.one[0] }));
      h.chain.open(s.scope, ...s.one);
      expect(await ask(h, s.scope, s.two, { ...INTO, complete })).toEqual(refusal('has_wallet', { method: s.one[0] }));
    }
  });

  it('both are removed one after the other and sign in: the first one removed doesn’t pass because the second still looks like a member', async () => {
    const h = await harness();
    for (const { complete, swap } of each) {
      const s = await joined(h, swap);
      h.chain.link(s.scope, ROOT, s.two);
      h.chain.unlink(s.scope, ROOT, s.two);
      // `one` is gone too, unseen by the block, and its login went out.
      await putMark(s.scope, `${s.one[0]}:${s.one[1]}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      expect(await ask(h, s.scope, s.two, { complete })).toMatchObject(refusal('in_use', { method: s.one[0] }));
      // Really still a member, as a later block says: two wallets on purpose.
      h.clock.now += 10_000;
      await confirm(s.g, s.e, h.clock.now);
      blocksAt(h, h.clock.now - 1500);
      expect(await ask(h, s.scope, s.two, { complete })).toEqual(opened('anyway'));
    }
  });

  it('it signs in, unread by the API, while the other method waits to join the old wallet: no certain answer, no mark', async () => {
    const h = await harness();
    for (const { complete, swap } of each) {
      const s = await joined(h, swap);
      await putMark(s.scope, `${s.two[0]}:${s.two[1]}`, { at_ms: 1, token_end_ms: 2 });
      h.chain.link(s.scope, ROOT, s.two, false);
      expect(await ask(h, s.scope, s.one, { complete, unread: true })).toEqual(refusal('unavailable'));
      expect(await marksOf(s.scope)).toHaveLength(2);
    }
  });

  it('the clocks: 4 seconds behind the blocks a login’s mark still counts as later than the block; ahead of them, only the wait is longer', async () => {
    const h = await harness();
    for (const [skew, after] of [[-4000, 10_000], [0, 10_000], [4000, 15_000]] as const) {
      const s = await joined(h, false);
      // `skew`: this Worker's clock less the blocks' own.
      const blocks = () => blocksAt(h, h.clock.now - skew - 1500);
      await putMark(s.scope, `${s.one[0]}:${s.one[1]}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      blocks();
      expect(await ask(h, s.scope, s.two, INTO), String(skew)).toMatchObject({ reason: 'in_use' });
      // Still in the wallet in a much later block: it never was removed.
      h.clock.now += after;
      await confirm(s.g, s.e, h.clock.now);
      blocks();
      expect(await ask(h, s.scope, s.two, INTO), String(skew)).toEqual(opened('joined'));
    }
  });
});

describe('an ordinary member of a wallet, and its owner', () => {
  const ROOT: [string, string] = ['passkey', PASSKEY];

  it('the API couldn’t read NEAR: in at once, whatever the wallet is made of and however many sign-ins it has', async () => {
    const h = await harness();
    blocksAt(h, h.clock.now - 1500);
    for (const complete of [true, false]) {
      const both = await pair(h);
      h.chain.open(both.scope, ...ROOT);
      for (const who of [['google', both.g], ['email', both.e]] as [string, string][]) {
        h.chain.link(both.scope, ROOT, who);
        await putMark(both.scope, `${who[0]}:${who[1]}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      }
      for (const who of [['google', both.g], ['email', both.e]] as ['google' | 'email', string][]) {
        expect(await ask(h, both.scope, who, { complete, unread: true })).toEqual(opened('joined'));
        // Such a login leaves a mark, so the same person's other one goes through some seconds later.
        h.clock.now += 10_000;
        blocksAt(h, h.clock.now - 1500);
      }
      // The only sign-in beside the passkey, NEAR down for the email service too.
      const one = await pair(h);
      h.chain.open(one.scope, ...ROOT);
      h.chain.link(one.scope, ROOT, ['email', one.e]);
      await putMark(one.scope, `email:${one.e}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      h.chain.disagree = true;
      expect(await ask(h, one.scope, ['email', one.e], { complete, unread: true })).toEqual(opened('known'));
      h.chain.disagree = false;
    }
  });

  it('adding the second sign-in beside an active one: at once without marks or with old ones, a few seconds after the first otherwise', async () => {
    const h = await harness();
    const n = h.clock.now;
    blocksAt(h, n - 1500);
    const cases: [string, { at_ms: number; token_end_ms: number; has_wallet: number }[], string][] = [
      ['none', [], 'open'],
      ['the link’s and the directory’s, old', [{ at_ms: 1, token_end_ms: 2, has_wallet: 1 }, { at_ms: n - HOUR, token_end_ms: 0, has_wallet: 1 }], 'open'],
      ['a backup chosen at sign-up 10 seconds ago', [{ at_ms: n - 10_000, token_end_ms: n + 9 * MIN, has_wallet: 1 }], 'open'],
      ['the same 3 seconds ago', [{ at_ms: n - 3000, token_end_ms: n + 9 * MIN, has_wallet: 1 }], 'refused'],
    ];
    for (const complete of [true, false]) {
      for (const [name, marks, result] of cases) {
        const { scope, g, e } = await pair(h);
        h.chain.open(scope, ...ROOT);
        h.chain.link(scope, ROOT, ['google', g]);
        for (const m of marks) await putMark(scope, `google:${g}`, m);
        expect(await ask(h, scope, ['email', e], { complete, joins: { provider: 'passkey', sub: PASSKEY } }), name).toMatchObject(result === 'open' ? { result } : { result, reason: 'in_use' });
      }
    }
  });

  it('a member whose address also has another wallet: no certain answer while the API can’t read NEAR, never "use the other one"', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, ...ROOT);
    h.chain.link(scope, ROOT, ['email', e]);
    h.chain.open(scope, 'google', g);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], { unread: true })).toEqual(refusal('unavailable'));
  });

  /** Both sign-ins in one wallet, each with its old mark, and a Google wallet of somebody whose address nobody knows. */
  const besideUnknown = async (h: Harness) => {
    const both = await pair(h);
    h.chain.open(both.scope, 'google', both.g);
    h.chain.link(both.scope, ['google', both.g], ['email', both.e]);
    for (const who of [`google:${both.g}`, `email:${both.e}`]) await putMark(both.scope, who, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
    await putMark(both.scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1, no_address: 1 });
    blocksAt(h, h.clock.now - 1500);
    return both;
  };

  it('an email owner is not asked "Used Google here before?" because of somebody else’s Google wallet', async () => {
    const h = await harness();
    for (const complete of [true, false]) {
      const { scope, e } = await besideUnknown(h);
      expect(await ask(h, scope, ['email', e], { complete, unread: true })).toEqual(opened('joined'));
    }
  });

  it('removed while the check is still looking: asked after all, since a new wallet would open', async () => {
    const h = await harness();
    for (const complete of [true, false]) {
      const { scope, g, e } = await besideUnknown(h);
      // Right after NEAR was read the email sign-in is removed and Google gets another mark: the write fails, NEAR is read again.
      const real = h.chain.standingsOnBoth.bind(h.chain);
      let reads = 0;
      h.chain.standingsOnBoth = async (...args) => {
        const seen = await real(...args);
        if (reads++ === 0) {
          h.chain.unlink(scope, ['google', g], ['email', e]);
          await putMark(scope, `google:${g}`, { at_ms: 3, token_end_ms: 4, has_wallet: 1 });
        }
        return seen;
      };
      expect(await ask(h, scope, ['email', e], { complete, unread: true })).toEqual(refusal('google_unknown'));
      expect(reads).toBeGreaterThan(1);
      h.chain.standingsOnBoth = real;
    }
  });
});

describe('one login with both sign-ins', () => {
  it('is refused while either waits to be linked, also to the other one: NEAR takes no login with it', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${g}`, { at_ms: h.clock.now - MIN, token_end_ms: h.clock.now + HOUR });
    h.chain.link(scope, ['email', e], ['google', g], false);
    blocksAt(h, h.clock.now);
    for (const joins of [{ provider: 'email' as const, sub: e }, { provider: 'google' as const, sub: g }]) expect(await ask(h, scope, [['email', e], ['google', g]], { joins })).toEqual(refusal('link_pending'));
  });
});

describe('this sign-in itself', () => {
  it('waits to be linked: told so, whatever the other one’s marks say', async () => {
    const h = await harness();
    for (const token_end_ms of [h.clock.now + HOUR, h.clock.now - MIN]) {
      const { scope, g, e } = await pair(h);
      blocksAt(h, h.clock.now);
      await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms });
      h.chain.link(scope, ['passkey', PASSKEY], ['google', g], false);
      expect(await ask(h, scope, ['google', g])).toEqual(refusal('link_pending'));
      expect(await names(scope)).toEqual([`email:${e}`]);
    }
  });
});

describe('the API couldn’t read the sign-in on NEAR', () => {
  it('a mark that has a wallet lets its owner in, with a new mark; any other mark goes through the check; a link always does', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'email', e);
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['google', g], { unread: true })).toEqual(refusal('has_wallet', { method: 'email' }));
    const reads = h.chain.standingReads.length;
    // Nobody reads NEAR for an ordinary owner: it may well be down.
    h.chain.failViews = true;
    expect(await ask(h, scope, ['email', e], { unread: true })).toEqual({ v: 1, result: 'open', marked: true, how: 'known' });
    h.chain.failViews = false;
    expect(h.chain.standingReads).toHaveLength(reads);
    expect(await marksOf(scope)).toHaveLength(2);
    const second = newGoogle();
    await confirm(second, e, h.clock.now);
    h.chain.open(scope, 'google', second);
    await putMark(scope, `google:${second}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], { unread: true, joins: { provider: 'google', sub: g } })).toMatchObject({ result: 'refused', reason: 'has_wallet' });
  });

  it('a sign-in removed from a wallet keeps its mark: it gets in only if the address has no other wallet, and is seen by the other method from then on', async () => {
    const h = await harness();
    for (const complete of [true, false]) {
      const { scope, g, e } = await pair(h);
      await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      await putMark(scope, `google:${g}`, { at_ms: 3, token_end_ms: 4, has_wallet: 1 });
      h.chain.open(scope, 'google', g);
      expect(await ask(h, scope, ['email', e], { unread: true, complete })).toEqual(refusal('has_wallet', { method: 'google' }));
      // Google is only just opening its wallet: a mark without a result stands against it too.
      const b = await pair(h);
      await putMark(b.scope, `email:${b.e}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      await putMark(b.scope, `google:${b.g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      expect(await ask(h, b.scope, ['email', b.e], { unread: true, complete })).toMatchObject(refusal('in_use', { method: 'google' }));
      // The other way round: email gets in unread, and Google meets the mark of that login.
      const c = await pair(h);
      await putMark(c.scope, `email:${c.e}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      const first = request(h, c.scope, ['email', c.e], { unread: true, complete });
      expect(await check(h, first)).toEqual(opened('known'));
      expect(await ask(h, c.scope, ['google', c.g], { complete })).toMatchObject(refusal('in_use', { method: 'email' }));
      // Nothing was sent after all: only that mark goes.
      await result(h, c.scope, first.markId, 'not_sent');
      expect((await marksOf(c.scope)).map((m) => m.has_wallet)).toEqual([1]);
    }
  });

  it('an owner with two sign-ins in one wallet still gets in, from NEAR', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'google', g);
    h.chain.link(scope, ['google', g], ['email', e]);
    for (const who of [`google:${g}`, `email:${e}`]) await putMark(scope, who, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
    for (const who of [['google', g], ['email', e]] as ['google' | 'email', string][]) expect(await ask(h, scope, who, { unread: true })).toEqual(who[0] === 'google' ? { v: 1, result: 'open', marked: false, how: 'known' } : opened('joined'));
  });

  it('its own mark without a wallet is no way in: the whole check runs, questions included', async () => {
    const h = await harness();
    const { scope, e } = await pair(h);
    await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1, no_address: 1 });
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 2 });
    expect(await ask(h, scope, ['email', e], { unread: true })).toEqual(refusal('google_unknown'));
  });

  it('two at the same moment, both with an old mark: never both', { retry: 0 }, async () => {
    const h = await harness();
    for (let i = 0; i < 20; i++) {
      const { scope, g, e } = await pair(h);
      await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 2, has_wallet: 1 });
      blocksAt(h, h.clock.now);
      const both = await Promise.all([ask(h, scope, ['email', e], { unread: true }), ask(h, scope, ['google', g])]);
      expect(both.filter((a) => a.result === 'open').length, JSON.stringify(both)).toBeLessThanOrEqual(1);
    }
  });
});

describe('an older scope, where a wallet may have no mark', () => {
  it('the other sign-in is read on NEAR on both providers: a wallet without a mark refuses, nothing there opens', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    expect(await ask(h, scope, ['google', g], { complete: false })).toEqual(opened('first'));
    expect(h.chain.standingReads).toEqual([{ signIns: [`google:${g}`, `email:${e}`], atBlock: false }]);
    const b = await pair(h);
    h.chain.open(b.scope, 'email', b.e);
    expect(await ask(h, b.scope, ['google', b.g], { complete: false })).toEqual(refusal('has_wallet', { method: 'email' }));
    const c = await pair(h);
    h.chain.open(c.scope, 'google', c.g);
    expect(await ask(h, c.scope, ['email', c.e], { complete: false })).toEqual(refusal('has_wallet', { method: 'google' }));
    expect([await marksOf(b.scope), await marksOf(c.scope)]).toEqual([[], []]);
    // The same wallets, had the API called the scope complete: no mark, so nothing would be read. That word must be right.
    expect(await ask(h, c.scope, ['email', c.e])).toEqual(opened('first'));
  });

  it('every Google account at the address is read; one with a mark doesn’t hide one without; more than 8 can’t be read', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1 });
    blocksAt(h, h.clock.now);
    const quiet = newGoogle();
    await confirm(quiet, e, 1);
    h.chain.open(scope, 'google', quiet);
    expect(await ask(h, scope, ['email', e], { complete: false })).toEqual(refusal('has_wallet', { method: 'google' }));
    const many = newEmail();
    for (let i = 0; i < 8; i++) await confirm(newGoogle(), many, 1);
    expect(await ask(h, scope, ['email', many], { complete: false })).toEqual(opened('first'));
    const more = newEmail();
    for (let i = 0; i < 9; i++) await confirm(newGoogle(), more, 1);
    expect(await ask(h, scope, ['email', more], { complete: false })).toEqual(refusal('unavailable'));
  });

  it('an account record without a mark: somebody used that sign-in here unseen, so no certain answer', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    blocksAt(h, h.clock.now + HOUR);
    h.chain.link(scope, ['google', g], ['passkey', PASSKEY], false);
    h.chain.unlink(scope, ['google', g], ['passkey', PASSKEY]);
    expect(await ask(h, scope, ['email', e], { complete: false })).toEqual(refusal('unavailable'));
    expect(await marksOf(scope)).toEqual([]);
  });

  it('two judgements that need more NEAR calls than a request may make: stopped before them, with no certain answer', async () => {
    const h = await harness();
    const crowd = async (n: number) => {
      const [scope, e] = [newScope(), newEmail()];
      for (let i = 0; i < n; i++) await confirm(newGoogle(), e, 1);
      h.chain.standingReads.length = 0;
      // Somebody new appears at the address during every judgement but the last one allowed.
      let late = 0;
      h.chain.duringStandings = async () => void (late++ < 1 && (await confirm(newGoogle(), e, 2)));
      const answer = await ask(h, scope, ['email', e], { complete: false });
      h.chain.duringStandings = null;
      expect(await names(scope)).toEqual(answer.result === 'open' ? [`email:${e}`] : []);
      return { answer, calls: h.chain.standingReads.reduce((sum, r) => sum + standingsCalls(r.signIns.length, r.atBlock), 0) };
    };
    expect(await crowd(3)).toEqual({ answer: opened('first'), calls: 16 + 20 });
    // 28 calls are made, and 32 more would be too many.
    expect(await crowd(6)).toEqual({ answer: refusal('unavailable'), calls: 28 });
    expect(MAX_NEAR_CALLS).toBeLessThanOrEqual(42);
  });

  it('a login with its link: its own two sign-ins don’t count among the eight others, also where a token’s end must be proved', async () => {
    const h = await harness();
    blocksAt(h, h.clock.now);
    for (const [others, answer] of [[8, opened('joined')], [9, refusal('unavailable')]] as const) {
      const { scope, g, e } = await pair(h);
      h.chain.open(scope, 'google', g);
      const more = Array.from({ length: others }, newGoogle);
      for (const o of more) await confirm(o, e, 1);
      await putMark(scope, `google:${more[0]!}`, { at_ms: 1, token_end_ms: 1 });
      h.chain.standingReads.length = 0;
      expect(await ask(h, scope, [['google', g], ['email', e]], { complete: false, joins: { provider: 'google', sub: g } }), String(others)).toEqual(answer);
      expect(h.chain.standingReads.map((r) => standingsCalls(r.signIns.length, r.atBlock))).toEqual(others === 8 ? [MAX_NEAR_CALLS] : []);
    }
  });

  it('a wallet we know of that NEAR doesn’t show, among many: read at a block at once where two reads would be too many calls', async () => {
    const h = await harness();
    blocksAt(h, h.clock.now);
    for (const [many, blocks] of [[1, [false, true]], [7, [true]]] as const) {
      const { scope, g, e } = await pair(h);
      for (let i = 1; i < many; i++) await confirm(newGoogle(), e, 1);
      await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
      h.chain.standingReads.length = 0;
      expect((await ask(h, scope, ['email', e], { complete: false })).result).toBe('open');
      expect(h.chain.standingReads.map((r) => r.atBlock), String(many)).toEqual(blocks);
    }
  });

  it('a Google account first seen at the address while NEAR was being read is judged too', async () => {
    const h = await harness();
    const { scope, e } = await pair(h);
    const late = newGoogle();
    h.chain.open(scope, 'google', late);
    h.chain.duringStandings = () => confirm(late, e, h.clock.now) as Promise<void>;
    expect(await ask(h, scope, ['email', e], { complete: false })).toEqual(refusal('has_wallet', { method: 'google' }));
    expect(await marksOf(scope)).toEqual([]);
  });

  it('the providers disagree, NEAR can’t be read, or an answer is about another identity: no certain answer, nothing written', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    h.chain.disagree = true;
    expect(await ask(h, scope, ['google', g], { complete: false })).toEqual(refusal('unavailable'));
    h.chain.disagree = false;
    h.chain.failViews = true;
    expect(await ask(h, scope, ['google', g], { complete: false })).toEqual(refusal('unavailable'));
    h.chain.failViews = false;
    const honest = h.chain.identity.bind(h.chain);
    h.chain.identity = async (s, p, sub) => ({ ...(await honest(s, p, sub)), ...(p === 'email' ? { key: h.chain.ik(s, 'passkey', PASSKEY) } : {}) });
    expect(await ask(h, scope, ['google', g], { complete: false })).toEqual(refusal('unavailable'));
    // A member whose account nobody names, waiting or active.
    for (const status of ['member', 'pending'] as const) {
      h.chain.identity = async (s, p, sub) => ({ ...(await honest(s, p, sub)), ...(p === 'email' ? { status, root: null } : {}) });
      expect(await ask(h, scope, ['google', g], { complete: false }), status).toEqual(refusal('unavailable'));
    }
    expect(await marksOf(scope)).toEqual([]);
  });
});

describe('report: the mark is always written and nobody is refused', () => {
  it('says what the check would have said, from the marks alone', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    const report = { mode: 'report' } as const;
    expect(await ask(h, scope, ['google', g], report)).toEqual(opened('first'));
    expect(await ask(h, scope, ['email', e], report)).toEqual({ ...opened('first'), would: 'in_use' });
    h.clock.now += 3 * MIN;
    expect(await ask(h, scope, ['email', e], report)).toEqual({ ...opened('first'), would: 'in_use', person: true });
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], report)).toEqual({ ...opened('first'), would: 'has_wallet' });
    // Joined by its own link: not another wallet.
    expect(await ask(h, scope, ['email', newEmail()], { ...report, joins: { provider: 'google', sub: g } })).toEqual(opened('first'));
    const b = newScope();
    expect(await ask(h, b, ['google', newGoogle()], report)).toEqual({ ...opened('first'), would: 'no_address' });
    expect(await ask(h, b, ['email', newEmail()], report)).toEqual({ ...opened('first'), would: 'google_unknown' });
    expect((await marksOf(b)).map((m) => [m.how, m.no_address])).toEqual([['report', 0], ['report', 1]]);
    // Nobody is asked who joins the wallet their email sign-in has: not counted then. Without such a wallet it is.
    const p = await pair(h);
    await putMark(p.scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1, no_address: 1 });
    const joins = { ...report, joins: { provider: 'email', sub: p.e } as const };
    const both: ['google' | 'email', string][] = [['google', p.g], ['email', p.e]];
    expect(await ask(h, p.scope, both, joins)).toEqual({ ...opened('first'), would: 'google_unknown' });
    await putMark(p.scope, `email:${p.e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, p.scope, both, joins)).toEqual(opened('first'));
    // Another email sign-in's wallet says nothing about this one.
    expect(await ask(h, p.scope, ['email', newEmail()], report)).toEqual({ ...opened('first'), would: 'google_unknown' });
    // A mark whose token has ended, with no wallet known: it would have been replaced.
    const c = await pair(h);
    await putMark(c.scope, `google:${c.g}`, { at_ms: 1, token_end_ms: 1 });
    expect(await ask(h, c.scope, ['email', c.e], report)).toEqual(opened('first'));
    expect(h.chain.standingReads).toEqual([]);
  });
});

describe('trial: beside a sign-in that report has let in, whether `on` would have had an answer', () => {
  const trial = { mode: 'trial' } as const;
  const fine = { v: 1, result: 'open', marked: false, how: 'first' };
  const none = { ...fine, would: 'unavailable' };

  it('reads what `on` would read on NEAR, writes nothing, and says only whether that worked', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${g}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR, has_wallet: 1 });
    const before = await marksOf(scope);
    // Whatever `on` would have answered, a wallet here: it had an answer.
    h.chain.open(scope, 'google', g);
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('has_wallet', { method: 'google' }));
    const reads = h.chain.standingReads.length;
    expect(reads).toBeGreaterThan(0);
    expect(await ask(h, scope, ['email', e], trial)).toEqual(fine);
    expect(h.chain.standingReads.length).toBe(2 * reads);
    // NEAR can't be read.
    const read = h.chain.standingsOnBoth.bind(h.chain);
    h.chain.standingsOnBoth = () => Promise.reject(new ChainUnavailable('down'));
    expect(await ask(h, scope, ['email', e])).toEqual(refusal('unavailable'));
    expect(await ask(h, scope, ['email', e], trial)).toEqual(none);
    // NEAR is too slow: answered at the check's own limit.
    h.chain.standingsOnBoth = (...a) => new Promise((resolve) => setTimeout(resolve, 2600)).then(() => read(...a));
    const from = performance.now();
    expect(await ask(h, scope, ['email', e], trial)).toEqual(none);
    expect(performance.now() - from).toBeLessThan(2500);
    expect(await marksOf(scope)).toEqual(before);
  });

  it('nothing is read, and nothing counted, where `on` would answer without NEAR: nobody at the address, no address, an owner the marks know', async () => {
    const h = await harness();
    h.chain.standingsOnBoth = () => Promise.reject(new ChainUnavailable('down'));
    const { scope, g, e } = await pair(h);
    expect(await ask(h, scope, ['google', g], trial)).toEqual(fine);
    expect(await ask(h, scope, ['google', newGoogle()], { ...trial, complete: false })).toEqual(fine);
    expect(await ask(h, scope, ['email', e], { ...trial, complete: false })).toEqual(none);
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect(await ask(h, scope, ['email', e], { ...trial, unread: true })).toEqual(fine);
  });

  it('a login into the wallet its email sign-in has: `on` reads that wallet before it asks about Google, so a failed read counts', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    await putMark(scope, `google:${newGoogle()}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1, no_address: 1 });
    const joins = { ...trial, joins: { provider: 'email', sub: e } as const };
    const both: ['google' | 'email', string][] = [['google', g], ['email', e]];
    h.chain.open(scope, 'email', e);
    expect(await ask(h, scope, both, joins)).toEqual(fine);
    h.chain.standingsOnBoth = () => Promise.reject(new ChainUnavailable('down'));
    expect(await ask(h, scope, both, joins)).toEqual(none);
    expect(await ask(h, scope, both, { ...joins, noGoogleHere: true })).toEqual(fine);
  });
});

describe('trips to the database', () => {
  /** The batches a check sends (its taking back of a mark is not one). */
  const counted = (h: Harness): (() => number) => {
    const db = h.deps.env.DB;
    let n = 0;
    h.deps.env = { ...h.deps.env, DB: { prepare: db.prepare.bind(db), batch: (s: D1PreparedStatement[]) => (n++, db.batch(s)) } as unknown as D1Database };
    return () => {
      const was = n;
      n = 0;
      return was;
    };
  };

  it('one for a sign-in nothing stands against, a wallet without a mark possible or not, joining a wallet or not', async () => {
    const h = await harness();
    const trips = counted(h);
    const joins = { joins: { provider: 'passkey' as const, sub: PASSKEY } };
    for (const complete of [true, false]) {
      for (const over of [{ complete }, { complete, ...joins }]) {
        expect(await ask(h, newScope(), ['email', newEmail()], over)).toEqual(opened('first'));
        expect(trips(), JSON.stringify(over)).toBe(1);
      }
    }
    for (const over of [{}, joins]) {
      const { scope, g } = await pair(h);
      trips();
      expect(await ask(h, scope, ['google', g], over)).toEqual(opened('first'));
      expect(trips()).toBe(1);
    }
    expect(h.chain.standingReads).toEqual([]);
  });

  it('one for a sign-in refused by a mark: the write that failed has read what refuses it, and wrote nothing', async () => {
    const h = await harness();
    const trips = counted(h);
    for (const complete of [true, false]) {
      const { scope, g, e } = await pair(h);
      await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
      h.chain.open(scope, 'google', g);
      trips();
      expect(await ask(h, scope, ['email', e], { complete })).toEqual(refusal('has_wallet', { method: 'google' }));
      expect(trips()).toBe(1);
      expect(await names(scope)).toEqual([`google:${g}`]);
    }
  });

  it('where a wallet may have no mark, a Google account known at the address is read on NEAR before anything is written', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    h.chain.open(scope, 'google', g);
    expect(await ask(h, scope, ['email', e], { complete: false })).toEqual(refusal('has_wallet', { method: 'google' }));
    expect(h.chain.standingReads).toHaveLength(1);
    expect(await marksOf(scope)).toEqual([]);
    const free = await pair(h);
    let before: string[] | null = null;
    h.chain.duringStandings = async () => void (before = await names(free.scope));
    expect(await ask(h, free.scope, ['email', free.e], { complete: false })).toEqual(opened('first'));
    expect(before).toEqual([]);
  });

  it('a late address: the look that finds it writes the mark too, and one with a wallet at it still refuses', async () => {
    const h = await harness();
    const { scope, g } = { scope: newScope(), g: newGoogle() };
    const db = h.deps.env.DB;
    let n = 0;
    const e = newEmail();
    let arrives: () => Promise<unknown> = () => confirm(g, e, h.clock.now);
    // The address arrives just before the second look.
    h.deps.env = { ...h.deps.env, DB: { prepare: db.prepare.bind(db), batch: async (s: D1PreparedStatement[]) => (++n === 2 && (await arrives()), db.batch(s)) } as unknown as D1Database };
    expect(await ask(h, scope, ['google', g])).toEqual(opened('first'));
    expect(n).toBe(2);
    expect(await names(scope)).toEqual([`google:${g}`]);

    const late = newGoogle();
    await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.open(scope, 'email', e);
    n = 0;
    arrives = () => confirm(late, e, h.clock.now);
    expect(await ask(h, scope, ['google', late])).toEqual(refusal('has_wallet', { method: 'email' }));
    expect(await names(scope)).not.toContain(`google:${late}`);
  });
});

describe('time and failures', () => {
  const slowDb = (h: Harness, when: (sql: string) => boolean, ms: number): void => {
    const db = h.deps.env.DB;
    let held = false;
    h.deps.env = {
      ...h.deps.env,
      DB: new Proxy(db, {
        get: (t, p) => {
          if (p === 'prepare') return (sql: string) => ((held ||= when(sql)), t.prepare(sql));
          if (p === 'batch') {
            return async (s: D1PreparedStatement[]) => {
              const wait = held;
              held = false;
              const r = await t.batch(s);
              if (wait) await new Promise((done) => setTimeout(done, ms));
              return r;
            };
          }
          const v = (t as unknown as Record<string | symbol, unknown>)[p];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      }),
    };
  };

  it('NEAR hangs: no certain answer within 1.8 s, nothing written', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    h.chain.duringStandings = () => new Promise((done) => setTimeout(done, 2300));
    const from = Date.now();
    const res = check(h, request(h, scope, ['google', g], { complete: false }));
    expect(await res).toEqual(refusal('unavailable'));
    expect(Date.now() - from).toBeGreaterThan(1700);
    expect(await marksOf(scope)).toEqual([]);
  });

  it('out of time while it waits for a late address: refused, and no other look or write follows', async () => {
    const h = await harness();
    const [scope, g, e] = [newScope(), newGoogle(), newEmail()];
    const db = h.deps.env.DB;
    let trips = 0;
    h.deps.env = { ...h.deps.env, DB: { prepare: db.prepare.bind(db), batch: (s: D1PreparedStatement[]) => (trips++, db.batch(s)) } as unknown as D1Database };
    // The time limit runs out in the wait before the second look, just after the address has come: no real clock decides.
    const real = globalThis.setTimeout;
    let limit: (() => void) | null = null;
    let waits = 0;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((go: () => void, ms?: number) => {
      if (ms === WALLET_CHECK_ANSWER_MS) return void (limit = go);
      if (!limit || waits++ > 0) return real(go, 0);
      void confirm(g, e, h.clock.now).then(() => {
        limit!();
        real(go, 0);
      });
    }) as unknown as typeof setTimeout);
    try {
      expect(await ask(h, scope, ['google', g])).toEqual(refusal('unavailable'));
    } finally {
      spy.mockRestore();
    }
    expect([waits, trips]).toEqual([1, 1]);
    expect(await marksOf(scope)).toEqual([]);
  });

  it('the write lands but its answer comes too late: refused, and the mark is taken back', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    let written = 0;
    slowDb(h, (sql) => sql.startsWith('INSERT INTO wallet_marks') && ++written > 0, 2200);
    expect(await ask(h, scope, ['google', g])).toEqual(refusal('unavailable'));
    expect(written).toBeGreaterThan(0);
    expect(await marksOf(scope)).toEqual([]);
  });

  it('the database is down: 5xx, never an answer', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    h.deps.env = { ...h.deps.env, DB: { prepare: env.DB.prepare.bind(env.DB), batch: () => Promise.reject(new Error('d1 down')) } as unknown as D1Database };
    const res = await api(h, '/v1/email/wallet-check', request(h, scope, ['google', g]));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ code: 'internal', error: 'Internal error' });
  });

  it('the write lands but the database answers with an error: 5xx, and the mark is taken back', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    let landed = 0;
    const batch = async (statements: D1PreparedStatement[]) => {
      await env.DB.batch(statements);
      landed = (await marksOf(scope)).length;
      throw new Error('D1_ERROR: network connection lost');
    };
    h.deps.env = { ...h.deps.env, DB: { prepare: env.DB.prepare.bind(env.DB), batch } as unknown as D1Database };
    expect((await api(h, '/v1/email/wallet-check', request(h, scope, ['google', g]))).status).toBe(500);
    expect(landed).toBe(1);
    expect(await marksOf(scope)).toEqual([]);
    h.deps.env = { ...h.deps.env, DB: env.DB };
    expect(await ask(h, scope, ['email', e])).toEqual(opened('first'));
  });

  it('an attempt’s id used twice: the second fails, and the first one’s mark stays', async () => {
    const h = await harness();
    const { scope, g } = await pair(h);
    const req = request(h, scope, ['google', g]);
    expect(await check(h, req)).toEqual(opened('first'));
    expect((await api(h, '/v1/email/wallet-check', req)).status).toBe(500);
    expect((await marksOf(scope)).map((m) => m.mark_id)).toEqual([req.markId]);
  });
});

describe('the private routes', () => {
  const G = { provider: 'google', sub: '110000000000000000001' } as const;
  const bodies = (h: Harness): [string, unknown][] => [
    ['/v1/email/wallet-check', request(h, 's1', ['google', G.sub])],
    ['/v1/email/wallet-result', { v: 1, scopeId: 's1', markId: newMarkId(), outcome: 'has_wallet' }],
    ['/v1/email/wallet-import', { v: 1, signIns: [{ scopeId: 's1', ...G }], countFromMs: 0, countToMs: 1 }],
  ];

  it('from a browser, or with a client address: an unknown path, and nothing is written', async () => {
    const h = await harness();
    for (const [path, body] of bodies(h)) {
      for (const over of [{ ip: '198.51.100.9' }, { origin: 'https://vault.test' }, { origin: 'https://auth.test' }, { ip: '198.51.100.9', origin: 'https://evil.example' }]) {
        const res = await api(h, path, body, over);
        expect([res.status, ((await res.json()) as { code: string }).code], `${path} ${JSON.stringify(over)}`).toEqual([404, 'not_found']);
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
      }
    }
    expect(await marksOf('s1')).toEqual([]);
  });

  it('a body with a missing or unknown key is refused whole; only POST', async () => {
    const h = await harness();
    for (const [path, body] of bodies(h)) {
      const { v: _v, ...rest } = body as Record<string, unknown>;
      for (const bad of [rest, { ...(body as object), more: 1 }, null, []]) expect((await api(h, path, bad)).status, path).toBe(400);
      expect((await h.call(path, undefined, { ip: null, origin: null, method: 'GET' })).status).toBe(405);
    }
  });

  it('no limit: a shared office’s hundred new people in one minute all get their answer', { retry: 0 }, async () => {
    const h = await harness();
    const scope = newScope();
    const answers = await Promise.all(Array.from({ length: 150 }, () => ask(h, scope, ['email', newEmail()])));
    expect(answers.every((a) => a.result === 'open')).toBe(true);
  });
});

describe('wallet-import', () => {
  const importing = async (h: Harness, signIns: unknown[], span: [number, number] = [0, 0]) => {
    const res = await api(h, '/v1/email/wallet-import', { v: 1, signIns, countFromMs: span[0], countToMs: span[1] });
    expect(res.status).toBe(200);
    return (await res.json()) as { unmarked: number[]; unknown: { scopeId: string; count: number }[] };
  };

  it('a sign-in without a mark gets one, a known one is marked as having a wallet; again adds nothing, and names it again', async () => {
    const h = await harness();
    const { scope, g, e } = await pair(h);
    const own = await putMark(scope, `email:${e}`, { at_ms: 1, token_end_ms: 1 });
    const list = [{ scopeId: scope, provider: 'google', sub: g }, { scopeId: scope, provider: 'email', sub: e }];
    expect(await importing(h, list)).toEqual({ v: 1, unmarked: [0], unknown: [] });
    expect(await marksOf(scope)).toEqual([
      expect.objectContaining({ sign_in: `email:${e}`, mark_id: own, how: 'check', has_wallet: 1 }),
      expect.objectContaining({ sign_in: `google:${g}`, mark_id: directoryMarkId(`google:${g}`), how: 'directory', has_wallet: 1, token_end_ms: 0, no_address: 0 }),
    ]);
    // The first answer may never have arrived. Named as long as the directory alone ever told of it.
    expect((await importing(h, list)).unmarked).toEqual([0]);
    expect(await marksOf(scope)).toHaveLength(2);
    await putMark(scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    expect((await importing(h, list)).unmarked).toEqual([]);
    expect(directoryMarkId(`google:${g}`)).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(await importing(h, [])).toEqual({ v: 1, unmarked: [], unknown: [] });
  });

  it('a Google account’s address comes from the user directory if Google had verified it; otherwise the mark says it is unknown', async () => {
    const h = await harness();
    const scope = newScope();
    const [known, unverified, nowhere] = [newGoogle(), newGoogle(), newGoogle()];
    const address = `dir${uid()}@example.com`;
    for (const [sub, email, ok] of [[known, address, 1], [unverified, `x${uid()}@example.com`, 0]] as const) {
      await env.DB.prepare("INSERT INTO user_emails (provider, sub, email, email_verified, hosted, first_seen_ms, last_seen_ms) VALUES ('google', ?1, ?2, ?3, 1, 5, 77)").bind(sub, email, ok).run();
    }
    await importing(h, [known, unverified, nowhere].map((sub) => ({ scopeId: scope, provider: 'google', sub })));
    expect((await env.DB.prepare('SELECT google_sub, email_sub, seen_ms, hosted FROM google_addresses').all()).results).toEqual([{ google_sub: known, email_sub: await subOf(h, address), seen_ms: 77, hosted: 1 }]);
    expect(Object.fromEntries((await marksOf(scope)).map((m) => [m.sign_in, m.no_address]))).toEqual({ [`google:${known}`]: 0, [`google:${unverified}`]: 1, [`google:${nowhere}`]: 1 });
    // The email sign-in at that address now meets the wallet.
    h.chain.open(scope, 'google', known);
    expect(await ask(h, scope, ['email', await subOf(h, address)])).toEqual(refusal('has_wallet', { method: 'google' }));
  });

  it('an address the directory saw later than the one kept here counts too; an older one changes nothing', async () => {
    const h = await harness();
    const scope = newScope();
    const directory = async (seen: number) => {
      const [g, kept, listed] = [newGoogle(), `kept${uid()}@corp.example`, `listed${uid()}@corp.example`];
      await confirm(g, await subOf(h, kept), 50);
      await env.DB.prepare("INSERT INTO user_emails (provider, sub, email, email_verified, hosted, first_seen_ms, last_seen_ms) VALUES ('google', ?1, ?2, 1, 0, 5, ?3)").bind(g, listed, seen).run();
      await importing(h, [{ scopeId: scope, provider: 'google', sub: g }]);
      h.chain.open(scope, 'google', g);
      return { kept: await subOf(h, kept), listed: await subOf(h, listed) };
    };
    const later = await directory(51);
    for (const e of [later.kept, later.listed]) expect(await ask(h, scope, ['email', e])).toEqual(refusal('has_wallet', { method: 'google' }));
    const older = await directory(49);
    expect(await ask(h, scope, ['email', older.kept])).toEqual(refusal('has_wallet', { method: 'google' }));
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM google_addresses WHERE email_sub = ?1').bind(older.listed).first('n')).toBe(0);
  });

  it('counts the attempts of a span of time whose result is still unknown, per scope', async () => {
    const h = await harness();
    const [a, b] = [newScope(), newScope()].sort() as [string, string];
    const at = { token_end_ms: 1 };
    await putMark(a, `google:${newGoogle()}`, { ...at, at_ms: 10 });
    await putMark(a, `google:${newGoogle()}`, { ...at, at_ms: 19, how: 'report' });
    await putMark(b, `google:${newGoogle()}`, { ...at, at_ms: 15 });
    await putMark(b, `google:${newGoogle()}`, { ...at, at_ms: 20 });
    await putMark(b, `google:${newGoogle()}`, { ...at, at_ms: 9 });
    await putMark(b, `google:${newGoogle()}`, { ...at, at_ms: 15, has_wallet: 1 });
    await putMark(b, `google:${newGoogle()}`, { ...at, at_ms: 15, how: 'list' });
    expect((await importing(h, [], [10, 20])).unknown).toEqual([{ scopeId: a, count: 2 }, { scopeId: b, count: 1 }]);
  });

  it('200 sign-ins at once, a repeated one named each time it was new', async () => {
    const h = await harness();
    const scope = newScope();
    const list = Array.from({ length: 199 }, () => ({ scopeId: scope, provider: 'google', sub: newGoogle().padEnd(255, '7') }));
    const r = await importing(h, [...list, list[0]]);
    expect(r.unmarked).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(await marksOf(scope)).toHaveLength(199);
  });
});

describe('both providers, each at its own final block', () => {
  const [A, B] = ['https://one.test', 'https://two.test'];
  /** Two providers over one chain, each with its own block; `calls` says what was asked of which. */
  const near = (h: Harness, block: Record<string, unknown>, opts: { down?: string; differs?: boolean } = {}) => {
    const calls: { rpc: string; method: string; params: Record<string, unknown> }[] = [];
    const rpc = (async (url: string, init: RequestInit) => {
      const { method, params } = JSON.parse(init.body as string) as { method: string; params: Record<string, string> };
      calls.push({ rpc: url, method, params });
      if (opts.down === url) return new Response('', { status: 503 });
      if (method === 'block') return Response.json({ result: block[url] });
      const a = JSON.parse(atob(params.args_base64!)) as { scope_id: string; provider: string; sub: string };
      const answer =
        params.method_name === 'get_account'
          ? await h.chain.account(a.scope_id, a.provider, a.sub)
          : await h.chain.identity(a.scope_id, a.provider, a.sub).then((i) => ({ key: i.key, status: i.status, opened: i.opened || (opts.differs === true && url === B), root: i.root, account_epoch: i.accountEpoch }));
      return Response.json({ result: { result: [...new TextEncoder().encode(JSON.stringify(answer))] } });
    }) as unknown as typeof fetch;
    return { chain: new NearChain([A, B, 'https://spare.test'], env.SIGNER_ACCOUNT, rpc), calls };
  };
  const header = (hash: string, ms: number) => ({ header: { hash, timestamp_nanosec: `${ms}000999` } });

  it('reads each sign-in at the block whose time it names, and the earlier block is the proof', async () => {
    const h = await harness();
    const T = 1_800_000_000_000;
    const { chain, calls } = near(h, { [A]: header('hashA', T + 7), [B]: header('hashB', T + 3) });
    const g = { provider: 'google', sub: newGoogle() };
    const r = await chain.standingsOnBoth('s1', [g], { atBlock: true });
    expect(r.finalMs).toBe(T + 3);
    expect(r.standings).toEqual([{ identity: { key: h.chain.ik('s1', 'google', g.sub), status: 'own', opened: false, root: null, accountEpoch: 0 }, account: null }]);
    for (const [rpc, hash] of [[A, 'hashA'], [B, 'hashB']] as const) {
      const mine = calls.filter((c) => c.rpc === rpc);
      expect(mine[0]).toMatchObject({ method: 'block', params: { finality: 'final' } });
      expect(mine.slice(1).map((c) => [c.params.block_id, c.params.finality])).toEqual([[hash, undefined], [hash, undefined]]);
    }
    expect(calls).toHaveLength(6);
    calls.length = 0;
    expect((await chain.standingsOnBoth('s1', [g], { atBlock: false })).finalMs).toBeNull();
    expect(calls.map((c) => c.params.finality)).toEqual(Array(4).fill('final'));
  });

  it('one provider down, two different answers, or a block without a time: never an answer', async () => {
    const h = await harness();
    const good = { [A]: header('a', 1_800_000_000_000), [B]: header('b', 1_800_000_000_000) };
    const g = [{ provider: 'google', sub: newGoogle() }];
    for (const [opts, block] of [[{ down: B }, good], [{ down: A }, good], [{ differs: true }, good], [{}, { ...good, [B]: { header: { hash: 'b' } } }], [{}, { ...good, [A]: header('', 1_800_000_000_000) }]] as const) {
      await expect(near(h, block, opts).chain.standingsOnBoth('s1', g, { atBlock: true })).rejects.toThrow();
    }
  });
});
