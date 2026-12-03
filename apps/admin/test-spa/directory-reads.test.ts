// The user directory's read limit in the staff SPA (D951), run as the browser runs public/app.js: the quiet count on
// Your account (reached from "Signed in as" under the menu, never from the menu or the Users screen), and the Users
// screen's refusal, which says when to try again. The routes themselves: test/users.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Answer, type Call, boot, closeWindow } from './boot.ts';

afterEach(closeWindow);

const reads = (
  recent: Partial<{ count: number; retryAt: number | null }> = {},
  today: Partial<{ count: number; alerted: boolean }> = {},
  calls: Partial<{ count: number; retryAt: number | null }> | null = {},
  wide: Partial<{ count: number; retryAt: number | null }> | null = {},
) => ({
  recent: { count: 12, limit: 300, windowMs: 300_000, retryAt: null, ...recent },
  calls: calls === null ? null : { count: 4, limit: 30, windowMs: 300_000, retryAt: null, ...calls },
  wide: wide === null ? null : { count: 1, limit: 5, windowMs: 300_000, retryAt: null, ...wide },
  today: { day: '2026-12-02', count: 140, alertAfter: 2000, alerted: false, ...today },
});

/** Answers the count page's one call with `body` (or `fail`), and anything else with an empty list. */
const answering =
  (body: unknown, fail?: Answer) =>
  (c: Call): Answer =>
    c.path === '/api/me/directory-reads' ? (fail ?? { body }) : { body: { users: [], unverifiedWarning: 'x' } };

describe('Your account: the staff member’s own read count, out of the way (D951)', () => {
  it('is linked from “Signed in as” under the menu, not from the menu; the link marks the page it opens', async () => {
    const s = boot('/status', answering(reads()));
    const who = s.doc.getElementById('who')!;
    await vi.waitFor(() => expect(who.textContent).toContain('Signed in as staff@hana.example'));
    const link = who.querySelector('a')!;
    expect([link.textContent, link.getAttribute('href'), link.hasAttribute('data-link')]).toEqual(['Your account', '/account', true]);
    expect(link.getAttribute('aria-current')).toBeNull();
    expect(s.doc.getElementById('nav')!.textContent).not.toContain('Your account');
    link.click();
    await vi.waitFor(() => expect(s.text()).toContain('User records you’ve read'));
    expect(s.w.location.pathname).toBe('/account');
    expect(s.doc.getElementById('who')!.querySelector('a')!.getAttribute('aria-current')).toBe('page');
    expect(s.main().querySelector('h1')!.textContent).toBe('Your account');
  });

  it('shows the last 5 minutes’ look-ups and records against their limits, today, and the daily alert in plain words; reads the staff member’s own counts once', async () => {
    const s = boot('/account', answering(reads({ count: 12 }, { count: 1400 })));
    await vi.waitFor(() => expect(s.text()).toContain('12 of 300'));
    const t = s.text();
    expect(t).toContain('Signed in as staff@hana.example. Only you see the numbers on this page, and opening it doesn’t count as reading anything.');
    expect(t).toContain('Look-ups in the last 5 minutes4 of 30Look-ups pause at 30 and start again by themselves within 5 minutes.');
    expect(t).toContain('Broad searches in the last 5 minutes1 of 5A search by part of an email, or by a filter alone; each Next page counts as one more. A full email doesn’t count.');
    expect(t).toContain('Records in the last 5 minutes12 of 300Reads pause at 300 and start again by themselves within 5 minutes.');
    expect(t).toContain('A look-up is each list, search or person you open on the Users screen or in the Support ID lookup, even one that finds nobody.');
    expect(t).toContain('Records today1 400Since midnight UTC (2026-12-02).');
    expect(t).toContain('Daily alertAfter 2 000 in a dayPast this, Journear security gets an email, once a day. Your reads keep working.');
    expect(t).not.toMatch(/paused|Close to the limit|was emailed/u);
    expect(s.api().map((c) => [c.method, c.path, c.body])).toEqual([['GET', '/api/me/directory-reads', undefined]]);
    // Check again reads them again (it is free); nothing else is read.
    s.button('Check again').click();
    await vi.waitFor(() => expect(s.api()).toHaveLength(2));
    expect(s.api().every((c) => c.path === '/api/me/directory-reads')).toBe(true);
  });

  it('near the limit says so; at it, says until when reads are paused; a day past the alert says security was emailed', async () => {
    const near = boot('/account', answering(reads({ count: 251 }, { count: 2251, alerted: true })));
    await vi.waitFor(() => expect(near.text()).toContain('251 of 300'));
    expect(near.text()).toContain('Close to the limitAt 300 records or 30 look-ups in 5 minutes, reads pause for a few minutes and then start again by themselves.');
    expect(near.text()).toContain('Journear security was emailed about today’s count.');
    await closeWindow();
    const retryAt = Date.UTC(2026, 11, 2, 14, 4, 10);
    const paused = boot('/account', answering(reads({ count: 300, retryAt })));
    await vi.waitFor(() => expect(paused.text()).toContain('300 of 300'));
    // Rounded up to the minute: never a time at which reads are still paused.
    expect(paused.text()).toContain('Reads are paused until 14:05 UTCYou’ve read 300 records in the last 5 minutes, the most allowed. They start again by themselves; nothing else is needed.');
    expect(paused.text()).not.toContain('Close to the limit');
    expect(paused.main().querySelector('.jp-alert-warning')).not.toBeNull();
  });

  it('the look-up limit: near it and at it, in its own words; both full, the later time (when reads really start again)', async () => {
    const near = boot('/account', answering(reads({ count: 40 }, {}, { count: 25 })));
    await vi.waitFor(() => expect(near.text()).toContain('25 of 30'));
    expect(near.text()).toContain('Close to the limitAt 30 look-ups in 5 minutes, reads pause for a few minutes and then start again by themselves.');
    await closeWindow();
    const at = Date.UTC(2026, 11, 2, 14, 2, 5);
    const paused = boot('/account', answering(reads({ count: 52 }, {}, { count: 30, retryAt: at })));
    await vi.waitFor(() => expect(paused.text()).toContain('30 of 30'));
    expect(paused.text()).toContain('Look-ups are paused until 14:03 UTCYou’ve made 30 look-ups in the last 5 minutes, the most allowed. They start again by themselves; nothing else is needed.');
    await closeWindow();
    const later = Date.UTC(2026, 11, 2, 14, 4, 10);
    const both = boot('/account', answering(reads({ count: 300, retryAt: later }, {}, { count: 30, retryAt: at })));
    await vi.waitFor(() => expect(both.text()).toContain('30 of 30'));
    expect(both.text()).toContain('Reads are paused until 14:05 UTC');
    expect(both.text()).not.toContain('Look-ups are paused');
  });

  it('an issuer from before the look-up limit (no `calls`, no `wide`): records only, as before; one before the broad-search limit: no broad searches row', async () => {
    const s = boot('/account', answering(reads({ count: 12 }, {}, null, null)));
    await vi.waitFor(() => expect(s.text()).toContain('12 of 300'));
    expect(s.text()).not.toContain('Look-ups in the last');
    expect(s.text()).not.toContain('Broad searches');
    await closeWindow();
    const m = boot('/account', answering(reads({ count: 12 }, {}, {}, null)));
    await vi.waitFor(() => expect(m.text()).toContain('4 of 30'));
    expect(m.text()).not.toContain('Broad searches');
  });

  it('the broad-search limit (D951 option a): near it and at it in its own words, which say a full email still works with a support reference; a pause of every read wins over it, with the broad searches’ later end', async () => {
    const near = boot('/account', answering(reads({ count: 60 }, {}, { count: 8 }, { count: 4 })));
    await vi.waitFor(() => expect(near.text()).toContain('4 of 5'));
    expect(near.text()).toContain('Close to the limitAt 5 broad searches in 5 minutes, broad searches pause for a few minutes; you can still search by a full email address (with a support reference).');
    await closeWindow();
    const at = Date.UTC(2026, 11, 2, 14, 2, 5);
    const paused = boot('/account', answering(reads({ count: 75 }, {}, { count: 9 }, { count: 5, retryAt: at })));
    await vi.waitFor(() => expect(paused.text()).toContain('5 of 5'));
    expect(paused.text()).toContain('Broad searches are paused until 14:03 UTCYou’ve made 5 broad searches in the last 5 minutes, the most allowed. You can still search by a full email address (with a support reference) and open a user. Broad searches start again by themselves.');
    await closeWindow();
    // Look-ups paused too (until earlier): every read waits for them, so theirs is the note; broad searches end later,
    // and the note says when.
    const both = boot('/account', answering(reads({ count: 75 }, {}, { count: 30, retryAt: Date.UTC(2026, 11, 2, 14, 1, 0) }, { count: 5, retryAt: at })));
    await vi.waitFor(() => expect(both.text()).toContain('30 of 30'));
    expect(both.text()).toContain('Look-ups are paused until 14:01 UTCYou’ve made 30 look-ups in the last 5 minutes, the most allowed. They start again by themselves; nothing else is needed. Broad searches stay paused until 14:03 UTC.');
    expect(both.text()).not.toContain('Broad searches are paused');
    await closeWindow();
    // Broad searches ending first (or at once): the one note, no second time.
    const sooner = boot('/account', answering(reads({ count: 75 }, {}, { count: 30, retryAt: Date.UTC(2026, 11, 2, 14, 4, 0) }, { count: 5, retryAt: at })));
    await vi.waitFor(() => expect(sooner.text()).toContain('30 of 30'));
    expect(sooner.text()).toContain('Look-ups are paused until 14:04 UTC');
    expect(sooner.text()).not.toContain('stay paused');
  });

  it('a count that can’t be read says so in place, under the page’s title', async () => {
    const s = boot('/account', answering(null, { status: 503, body: { error: { code: 'directory_unavailable', message: 'The user directory (the email issuer) is unavailable in this environment or did not answer' } } }));
    await vi.waitFor(() => expect(s.text()).toContain('The user directory isn’t available'));
    expect(s.main().querySelector('h1')!.textContent).toBe('Your account');
  });
});

describe('the Users screen when the read limit refuses (D951)', () => {
  const retryAt = Date.UTC(2026, 11, 2, 14, 4, 10);
  const refused: Answer = { status: 429, body: { error: { code: 'rate_limited', message: 'You’ve read 300 user records in the last 5 minutes, the most allowed. Try again at 14:05 UTC.', retryAt, limitKind: 'records' } } };

  it('says what happened and when to try again; shows no count or limit otherwise, and never reads the count', async () => {
    const s = boot('/users', () => refused);
    await vi.waitFor(() => expect(s.text()).toContain('Too many user records read in a few minutes'));
    const t = s.text();
    expect(t).toContain('You’ve read 300 user records in the last 5 minutes, the most allowed. Try again at 14:05 UTC.');
    // The time once (after PR 183's review), then where the count is.
    expect(t).toContain('Your count is on Your account (the link under your name).');
    expect(t.match(/14:05 UTC/gu)).toHaveLength(1);
    expect(s.main().querySelector('[role=alert]')).not.toBeNull();
    expect(s.api().map((c) => c.path)).toEqual(['/api/users/search']);
    // Beyond the refusal, the screen names no limit or count (the Search panel's hint included).
    const hint = s.main().querySelector('.panel .hint')!.textContent!;
    expect(hint).toContain('Every search and every opened user is audited');
    expect(hint).not.toMatch(/\d/u);
  });

  it('the look-up limit refuses in its own words and title, the time once', async () => {
    const byCalls: Answer = { status: 429, body: { error: { code: 'rate_limited', message: 'You’ve made 30 user look-ups in the last 5 minutes, the most allowed. Try again at 14:05 UTC.', retryAt, limitKind: 'calls' } } };
    const s = boot('/users', () => byCalls);
    await vi.waitFor(() => expect(s.text()).toContain('Too many user look-ups in a few minutes'));
    const t = s.text();
    expect(t).toContain('You’ve made 30 user look-ups in the last 5 minutes, the most allowed. Try again at 14:05 UTC.');
    expect(t).toContain('Your count is on Your account (the link under your name).');
    expect(t.match(/14:05 UTC/gu)).toHaveLength(1);
    expect(t).not.toContain('Too many user records');
  });

  it('the broad-search limit refuses in its own words and title, the time once', async () => {
    const byWide: Answer = { status: 429, body: { error: { code: 'rate_limited', message: 'You’ve made 5 broad searches (by part of an email address, or by a filter alone) in the last 5 minutes, the most allowed. Searching by a full email address, with a support reference, still works. Try again at 14:05 UTC.', retryAt, limitKind: 'wide' } } };
    const s = boot('/users', () => byWide);
    await vi.waitFor(() => expect(s.text()).toContain('Too many broad searches in a few minutes'));
    const t = s.text();
    expect(t).toContain('Searching by a full email address, with a support reference, still works. Try again at 14:05 UTC.');
    expect(t.match(/14:05 UTC/gu)).toHaveLength(1);
  });

  it('the search box says beforehand which searches are broad, without a number', async () => {
    const s = boot('/users', () => ({ body: { users: [], unverifiedWarning: 'x' } }));
    await vi.waitFor(() => expect(s.text()).toContain('Nobody matches'));
    expect(s.text()).toContain('Searching by part of an email, or by a filter alone, is a broad search: only a few are allowed every few minutes, and each Next page counts as one more. A full email isn’t limited this way.');
  });

  it('a read limit this page doesn’t know (a newer issuer’s) gets a title that names no limit, and the server’s words', async () => {
    const byNew: Answer = { status: 429, body: { error: { code: 'rate_limited', message: 'A newer limit was reached. Try again at 14:05 UTC.', retryAt, limitKind: 'future' } } };
    const s = boot('/users', () => byNew);
    await vi.waitFor(() => expect(s.text()).toContain('Reads are paused for a few minutes'));
    const t = s.text();
    expect(t).toContain('A newer limit was reached. Try again at 14:05 UTC.');
    expect(t).not.toMatch(/Too many (user records|user look-ups|broad searches)/u);
    // No kind at all (an admin Worker that sends none) reads the same way.
    await closeWindow();
    const bare = boot('/users', () => ({ status: 429, body: { error: { code: 'rate_limited', message: 'Try again at 14:05 UTC.', retryAt } } }));
    await vi.waitFor(() => expect(bare.text()).toContain('Reads are paused for a few minutes'));
  });

  it('a screen that read fine shows no limit or count at all', async () => {
    const s = boot('/users', () => ({ body: { users: [], unverifiedWarning: 'x' } }));
    await vi.waitFor(() => expect(s.text()).toContain('Nobody matches'));
    expect(s.text()).not.toMatch(/\b(300|500|2 000)\b|an hour|a day|read limit/u);
  });

  it('another rate limit (no retryAt) keeps the plain “Too many requests” words', async () => {
    const s = boot('/users', () => ({ status: 429, body: { error: { code: 'rate_limited', message: 'slow down' } } }));
    await vi.waitFor(() => expect(s.text()).toContain('Too many requests'));
    expect(s.text()).toContain('Wait a few minutes, then try again.');
  });
});
