// `pnpm verify` gives a failing vitest test one retry (D985, scripts/vitest-retry.mjs), but never a race test: one that
// checks what happens when requests arrive at the same moment (a limit that racing can't pass, a token relayed once, a
// lock that lets one through). Such a test that passes on its second try has seen the race lost once: a regression,
// not flakiness. Every test that looks like one must set `{ retry: 0 }` (on itself or its describe), or be listed below
// with why it isn't one (by its whole title). The look: a title (with its describes') about concurrency, or a body
// that waits on calls at once: `Promise.all`/`allSettled`/`race` over `Array.from`/`.map`, over two calls of the same
// function side by side, or over two or more names the test set from calls it had already started.
//
// This is a backstop, not the definition: a race test the patterns miss still gets `{ retry: 0 }` by hand (as
// apps/api/test-anvil/halts.test.ts 9c has). Playwright's own list is apps/e2e/test/no-retry.test.ts.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '@hana-id/env';

/** Test titles (with their describes' titles) about concurrency. */
export const RACE_TITLE = /concurren|interleav|\brac(?:e|es|ing)\b|simultaneous|at the same time|in parallel|atomic/iu;

/** The flagged tests that are not race tests, by "<file> > <the whole title, as written>", and why. */
const NOT_RACES: Record<string, string> = {
  'apps/admin/test/email.test.ts > message keys: one per purpose and recipient, no address in them; each send carries its own, SendGrid never sees it': 'messages built side by side; each key is checked on its own',
  'apps/admin/test/status.test.ts > concurrent cold requests share one read': 'read sharing: how many reads, not a security property',
  'apps/api/test/app-cache.test.ts > holds at most ${APP_CACHE_MAX} apps, dropping the oldest': 'fills a cache to its size; no two requests compete',
  'apps/api/test/cron.test.ts > treats an execution someone else beat it to as a race, not a failure': 'the race is played in order by a stub; how a lost race is reported',
  'apps/api/test/governance-gate.test.ts > concurrent misses share one get_issuer read': 'read sharing: how many reads, not a security property',
  'apps/api/test/governance-status.test.ts > serves one snapshot per isolate for GOVERNANCE_CACHE_MS': 'a cache’s reads, not a security property',
  'apps/api/test/home-apps.test.ts > a failing chain read stops the reads and answers unknown, with the rows still there': 'apps seeded side by side; the checks run in order',
  'apps/api/test/home-identity.test.ts > no token, sub, header or Home key in the logs or a refusal': 'requests side by side only to gather their logs; the check is the logs’ text',
  'apps/api/test/migration-0027.test.ts > a copy that differs in any way aborts the whole file: the old tables, their rows and triggers untouched': 'rows built side by side; the migration runs once',
  'apps/api/test/origin-confirm.test.ts > one notice per confirmation with the contacts, who confirmed and the web addresses; acked once with exactly its removal links (7 days)': 'hashes computed side by side; the checks run in order',
  'apps/api/test/platform-limits.test.ts > L2: an organisation switched off leaves the count of organisations using kill switches at once': 'organisations seeded side by side; the admissions run in order',
  'apps/api/test/relayer.test.ts > waits for outcomes outside the critical section (a slow tx does not block the next dispatch)': 'that a slow transaction doesn’t hold others up: speed, not a security property',
  'apps/api/test/relayer.test.ts > splits the dispatch time into queue, chain reads, signing and reservation': 'timings reported per stage, not a security property',
  'apps/api/test/relayer.test.ts > spreads sessions over the keys and names a claim by key, expiry and counter': 'a pure function over many inputs',
  'apps/api/test/relayer.test.ts > routes by a keyed hash: the pool secret and the session key decide the index, never the key’s first bytes': 'a pure function over many inputs',
  'apps/api/test/rpc-retention.test.ts > deletes guarded changes closed more than 60 months ago and every change of an app deleted that long ago; open ones stay': 'rows seeded side by side; the retention job runs once',
  'apps/api/test/rpc-retention.test.ts > lists apps deleted 30 days ago or more, oldest first, never younger even with `before` now; pages with next': 'rows seeded side by side; the listing runs in order',
  'apps/api/test/session-use.test.ts > does not hold requests for other counters': 'that one counter doesn’t hold up another: speed, not a security property',
  'apps/api/test/usage.test.ts > with USAGE_DB at a refusing server every endpoint answers the same status, body and headers; usage_write_failed once per request after one retry': 'every endpoint asked side by side; each answer is checked on its own',
  'apps/api/test/usage.test.ts > one event per post-gate outcome on every endpoint; none for gate rejections or GET /v1/app': 'every endpoint asked side by side; each answer is checked on its own',
  'apps/api/test/vault.test.ts > retries a missing or unspent session for 2 s, uncached, then 404 unknown_session or 409 session_not_spent': 'two different requests side by side, each checked on its own',
  'apps/console/test/confirmations.test.ts > any member reads it; a viewer and an owner who isn’t an on-chain owner see why there’s no Confirm; the Confirm link finds the org; another org’s member gets 404; a GET changes nothing': 'members seeded side by side; the reads run in order',
  'apps/console/test/retention.test.ts > deletes owner grants applied or cancelled more than 60 months ago; an open grant stays whatever its age': 'rows seeded side by side; the retention job runs once',
  'apps/email-issuer/test/review.test.ts > 100 code mails a day per registrable domain, subdomains together; an exempt provider is not capped': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > one /24 gets at most 20% of a domain’s day; other requesters still get the rest; email_domain_cap at the cap': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a ticketed start skips the domain cap: a filled company domain never locks its owners out': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a drained mailbox still gives its owner 3 codes a day with a ticket; nobody else qualifies': 'apps seeded side by side; the caps are checked in order',
  'apps/email-issuer/test/review.test.ts > a ticket revoked after its challenge started gets no owner path on resend: domain cap and general budget apply (scan)': 'apps seeded side by side; the caps are checked in order',
  'packages/email/test/vectors.test.ts > every input of one person gives one sub (Gmail dots, empty +tag, googlemail, case, whitespace)': 'a pure function over many inputs',
  'packages/web/test/auth/home-page.test.ts > Show more reads the next page and adds to the list': 'pages built side by side; one Show more',
  'packages/web/test/gen-envs.test.ts > writes through a temp file renamed over the target, leaves nothing else, and skips an unchanged file': 'the build tool’s own file writes, not the product',
  'packages/web/test/near-call.test.ts > ${who}: the slow second provider\'s reads overlap the primary\'s, in one round': 'that the two reads overlap: speed, not a security property (path-check’s fail-closed test is retry 0)',
  'packages/web/test/path-check.test.ts > every read (the view and the root, on each provider) starts before any of them ends': 'that the reads overlap: speed, not a security property',
  'packages/web/test/client/evm-sponsor.test.ts > wallet_getCapabilities: atomic on the configured chains the vault sponsors, nothing elsewhere': '"atomic" is EIP-5792’s capability name, not a race',
  'packages/web/test/client/evm-sponsor.test.ts > several calls before ready share one wait': 'call sharing: how many waits, not a security property',
  'packages/web/test/vault/linking.test.ts > hana.account() calls within ACCOUNT_CACHE_MS share one get_account read; a later call reads again (W-L4)': 'read sharing: how many reads, not a security property',
  'scripts/test/anvil.test.ts > anvils started at once with the same chain id are each their own: own port, own state, own stop': 'the test tooling’s own nodes, not the product',
  'scripts/test/verify.test.ts > unit tests: the API\'s suite first, in a lane of its own; the rest ${V.UNIT_CONCURRENCY - 1} at a time beside it (${V.UNIT_CONCURRENCY} packages in all, D140, D942)': '"UNIT_CONCURRENCY" is verify’s own setting, not a race',
  'apps/api/test/share-session-check.test.ts > a check whose share was ended meanwhile by something else leaves the first revoke time': 'the share is ended first, then checked in order; which revoke time stays, no two requests compete',
  'apps/api/test/passkey-late-outcomes.test.ts > one read of each transaction a run (no polling), and at most LATE_CALL_BUDGET calls a run: the rows that don’t fit wait, untouched': 'rows read back side by side; the cron runs in order (a call count, not a race)',
  'apps/api/test/passkey-late-outcomes.test.ts > with four RPC endpoints (sandbox-dev) a late address refusal fits whole as a run’s first row; five of them are recorded one a run, none starved, each run within its budget': 'rows read back side by side; the cron runs in order (a call budget, not a race)',
};

/** The text between the bracket at `open` and its match. */
function inside(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++;
    else if (')]}'.includes(text[i]!) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

function topLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) (out.push(cur), (cur = ''));
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** The names a test body sets from a call it doesn't wait for (`const p = send(…)`, `p = send(…)`): promises already
 * started, which a later `Promise.all([p, q])` or `Promise.race([p, …])` then has running at once. */
function startedCalls(body: string): Set<string> {
  const out = new Set<string>();
  for (const m of body.matchAll(/(?:\b(?:const|let|var)\s+|^\s*|[;{]\s*)([A-Za-z_$][\w$]*)\s*(?::\s*[^=;\n{}()]+?)?=\s*(?!await\b)(?:void\s+)?[A-Za-z_$][\w$.!?]*\s*(?:<[^>]*>)?\(/gmu)) {
    out.add(m[1]!);
  }
  return out;
}

/** Whether a test body waits on calls at once: `Promise.all`/`allSettled`/`race` over a generated list, over two calls
 * of the same function side by side, or over two or more names it set from calls already started. */
export function sendsCopiesAtOnce(body: string): boolean {
  let started: Set<string> | null = null;
  for (const m of body.matchAll(/Promise\.(?:all|allSettled|race)\(/gu)) {
    const arg = inside(body, m.index + m[0].length - 1).trim();
    if (/Array\.from\(|\.map\(|new Array\(|Array\(\d|\.fill\(/u.test(arg)) return true;
    if (arg.startsWith('[')) {
      const items = topLevel(inside(arg, 0)).map((e) => e.trim());
      const callees = items.map((e) => /^(?:await\s+)?([\w.$]+)\s*(?:<[^>]*>)?\(/u.exec(e)?.[1]).filter(Boolean);
      if (new Set(callees).size < callees.length) return true;
      started ??= startedCalls(body);
      const names = items.filter((e) => /^[A-Za-z_$][\w$]*$/u.test(e) && started!.has(e));
      if (new Set(names).size >= 2) return true;
    }
  }
  return false;
}

export interface FoundTest {
  file: string;
  line: number;
  title: string;
  /** The test's title after its describes' titles. */
  path: string;
  body: string;
  /** `retry: 0` on the test or one of its describes. */
  noRetry: boolean;
}

const BLOCK = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*(['"`])((?:\\.|(?!\4).)*)\4/u;
/** A block whose title starts on the next line (`it(` then `'title',`). */
const BLOCK_OPEN = /^(\s*)(describe|it|test)((?:\.\w+(?:\([^)]*\))?)*)\(\s*$/u;

/** The vitest tests of a file's text, by indentation (each block ends at the first `})` at its own indentation). */
export function testsOf(file: string, text: string): FoundTest[] {
  const lines = text.split('\n');
  const out: FoundTest[] = [];
  const stack: { indent: number; end: number; title: string; noRetry: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    while (stack.length && i > stack.at(-1)!.end) stack.pop();
    let m = BLOCK.exec(lines[i]!);
    // The header: up to the line that opens the test's function (its options may be on a line of their own).
    let headEnd = i;
    if (!m && BLOCK_OPEN.test(lines[i]!) && i + 1 < lines.length) {
      m = BLOCK.exec(`${BLOCK_OPEN.exec(lines[i]!)![0]}${lines[i + 1]!.trim()}`);
      headEnd = i + 1;
    }
    if (!m) continue;
    while (headEnd < i + 4 && headEnd + 1 < lines.length && !/=>|function\b/u.test(lines[headEnd]!)) headEnd++;
    const indent = m[1]!;
    let end = headEnd + 1;
    while (end < lines.length && !lines[end]!.startsWith(`${indent}})`) && !lines[end]!.startsWith(`${indent})`)) end++;
    const noRetry = lines.slice(i, headEnd + 1).some((l) => /\bretry: 0\b/u.test(l));
    if (m[2] === 'describe') {
      stack.push({ indent: indent.length, end, title: m[5]!, noRetry });
      continue;
    }
    out.push({
      file,
      line: i + 1,
      title: m[5]!,
      path: [...stack.map((d) => d.title), m[5]!].join(' > '),
      body: lines.slice(headEnd + 1, end).join('\n'),
      noRetry: noRetry || stack.some((d) => d.noRetry),
    });
  }
  return out;
}

const looksLikeRace = (t: FoundTest) => RACE_TITLE.test(t.path) || sendsCopiesAtOnce(t.body);
/** Whether a NOT_RACES entry names the test: its file and its whole title. */
const names = (key: string, t: FoundTest) => key === `${t.file} > ${t.title}`;
const allowedWhy = (t: FoundTest) => Object.entries(NOT_RACES).find(([k]) => names(k, t))?.[1];

/** Where the tests are. Named as paths so verify runs this suite for a change in any of them (verify.mjs scanReads). */
const TEST_ROOTS = ['apps/', 'packages/', 'examples/', 'scripts/'];
/** This file, whose own titles talk about race tests. */
const SELF = 'scripts/test/no-retry-races.test.ts';
// Tracked files and new ones not yet added (a new test is checked before its first commit); not ignored ones.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\n')
  .filter((f) => f !== SELF && /\.test\.[cm]?[jt]sx?$/u.test(f) && TEST_ROOTS.some((r) => f.startsWith(r)) && existsSync(join(repoRoot, f)));
const all = files.flatMap((f) => testsOf(f, readFileSync(join(repoRoot, f), 'utf8')));
const flagged = all.filter(looksLikeRace);

describe('vitest race tests are never retried (D985)', () => {
  it('every test that looks like a race test sets retry 0, or is listed with why it is not one', () => {
    const missing = flagged.filter((t) => !t.noRetry && !allowedWhy(t)).map((t) => `${t.file}:${t.line} ${t.title}`);
    expect(missing).toEqual([]);
  });

  it('each listed test still exists, still looks like one, and doesn’t also set retry 0', () => {
    const stale = Object.keys(NOT_RACES).filter((k) => !flagged.some((t) => !t.noRetry && names(k, t)));
    expect(stale).toEqual([]);
  });

  it('finds the known race tests (so the checks above check something), each set to retry 0', () => {
    const known = [
      ['apps/api/test/session-use.test.ts', 'holds a second request for the same counter'],
      ['packages/web/test/client/approval-window.test.ts', 'a second request while the window it opened is open'],
      ['packages/web/test/client/ethereum.test.ts', 'two at once: one sign-out'],
      ['apps/api/test/owner-actions.test.ts', 'relays concurrent copies of one owner token only once'],
      ['apps/api/test/evm-relayer.test.ts', 'N concurrent sends get N consecutive nonces'],
      ['apps/api/test/rate-limiter-budget.test.ts', 'concurrent spends timed either side of it'],
      ['apps/api/test/console-kill-limits.test.ts', 'suspensions: 18 of the hour’s 20 used, five at once'],
      ['apps/email-issuer/test/support-links.test.ts', 'two presses at once'],
      ['packages/web/test/vault/identity.test.ts', 'tabs of one session share the token'],
    ];
    for (const [file, start] of known) {
      const t = flagged.find((x) => x.file === file && x.title.startsWith(start!));
      expect(t, `${file} > ${start}`).toBeDefined();
      expect(t!.noRetry, `${file} > ${start}`).toBe(true);
    }
    expect(all.length).toBeGreaterThan(5_000);
  });

  it('the patterns', () => {
    expect(sendsCopiesAtOnce('await Promise.all(Array.from({ length: 4 }, () => send()))')).toBe(true);
    expect(sendsCopiesAtOnce('const [a, b] = await Promise.all([press(t), press(t)]);')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all(ids.map((id) => cancel(id)))')).toBe(true);
    expect(sendsCopiesAtOnce('await Promise.all([seedApp(), seedOrg()])')).toBe(false);
    expect(sendsCopiesAtOnce('await press(t); await press(t);')).toBe(false);
    // Promises started first, then waited on together (or raced).
    expect(sendsCopiesAtOnce('const first = use(c);\nconst second = use(c);\nawait Promise.all([first, second]);')).toBe(true);
    expect(sendsCopiesAtOnce('const p = hana.sign(a);\nconst q = hana.sign(b);\nconst r = await Promise.race([p, q]);')).toBe(true);
    expect(sendsCopiesAtOnce('const a = await seedApp();\nconst b = await seedOrg();\nawait Promise.all([a, b]);')).toBe(false);
    expect(sendsCopiesAtOnce('const p = send();\nawait Promise.race([p, tick])')).toBe(false);
    const found = testsOf('x.test.ts', [
      "describe('limits', { retry: 0 }, () => {",
      "  it('two at once', async () => {",
      '    await Promise.all([a(), a()]);',
      '  });',
      '});',
      "it('alone', { retry: 0 }, () => {",
      '});',
      "it('plain', () => {",
      '});',
      'it(',
      "  'a title on the next line',",
      '  { retry: 0 },',
      '  async () => {',
      '    const a = go();',
      '    const b = go();',
      '    await Promise.all([a, b]);',
      '  },',
      ');',
    ].join('\n'));
    expect(found.map((t) => [t.path, t.noRetry, looksLikeRace(t)])).toEqual([
      ['limits > two at once', true, true],
      ['alone', true, false],
      ['plain', false, false],
      ['a title on the next line', true, true],
    ]);
    // An allow-list entry names a whole title, never a start of one.
    const t = found[2]!;
    expect([names('x.test.ts > plain', t), names('x.test.ts > pla', t)]).toEqual([true, false]);
  });
});
