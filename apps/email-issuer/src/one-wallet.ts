// One wallet per person: Google and email with the same address open the same wallet in one scope. Right before the API
// sends a login that would open a new wallet, it asks here. The answer rests on two tables (migrations/0007): the
// addresses Google confirmed, and one mark per attempt to open a wallet. In one database transaction the attempt writes
// its own mark only if no mark of the other sign-in stands against it, so of two sign-ins at the same moment one always
// sees the other. Four rules hold everywhere:
//
//   1. a mark goes only through the attempt that wrote it, if that attempt sent nothing;
//   2. any other mark is replaced only once its token can no longer be used AND NEAR, read after that moment, shows
//      nothing for its sign-in; the write then looks the marks up again and stands only if they are the judged ones;
//   3. "complete" (every wallet of the scope has a mark) is what the API says, never a guess made here;
//   4. no certain answer means no new wallet.
//
// Nothing here logs or returns a `sub`, an address, a mark's id or the marks that were judged.
import { WALLET_CHECK_ANSWER_MS, type RefusalReason, type WalletCheckAnswer, type WalletCheckRequest, type WalletImportAnswer, type WalletImportRequest, type WalletResultRequest } from '@hana-id/console-core';
import { emailSub, normalizeEmail } from '@hana-id/email';
import { base64UrlEncode, sha256, toHex, utf8 } from './bytes.ts';
import { type Standing, ChainUnavailable, standingsCalls } from './chain.ts';
import { type Judgement, type Side, judge, reaches, rootIk } from './decide.ts';
import type { Deps } from './deps.ts';
import { EMAIL_PROVIDER, PASSKEY_PROVIDER, identityKey } from './layouts.ts';
import { NON_HOSTED_HINT_TTL_MS } from './limits.ts';
import { log } from './log.ts';
import { type StepTimes, timed } from './timing.ts';

/** How old Google's word about an address may be when a new Google wallet opens (the SQL below says 900000 too). */
export const ADDRESS_FRESH_MS = 15 * 60_000;
/** A late address (the window sends it beside the login): looked for this often, for this long. */
const ADDRESS_WAIT_MS = 1000;
const ADDRESS_POLL_MS = 150;
/** More other sign-ins than this can't be read in time: no certain answer. The request's own two don't count. */
export const MAX_OTHERS = 8;
/**
 * NEAR calls one check may make: enough to read a login with its link and `MAX_OTHERS` others once, at a block. The Workers
 * free plan lets a request make 50 outside calls and fails every one after that, so a check that would need more stops
 * before them, with no certain answer. Its NEAR calls are the only outside calls it makes, and none is made twice.
 */
export const MAX_NEAR_CALLS = 42;
/**
 * A final block is taken as later than a mark only from this far on: the mark has this Worker's time, the block its
 * producer's. A clock that is behind by less than this can't make a mark look older than it is; one that is ahead only
 * makes a person wait longer.
 */
export const CLOCK_MARGIN_MS = 5000;
/** A mark whose result is still unknown after this counts as "NEAR never told us". */
const UNKNOWN_AFTER_MS = 2 * 60_000;

type Provider = 'google' | 'email';
interface SignIn {
  provider: Provider;
  sub: string;
}
const signInOf = (s: { provider: string; sub: string }): string => `${s.provider}:${s.sub}`;
const other = (p: Provider): Provider => (p === 'google' ? 'email' : 'google');

// ---- the SQL ----
//
// ?1 scope, ?2 the sign-in's sub, ?3 the attempt's mark id, ?4 now, ?5 the judged set, ?6 the token's end, ?7 1 when the
// person said "No" to "Used Google here before?", ?8 the Google sign-in whose wallet is being joined, or ''.

/** What stands against a Google sign-in: marks of the email sign-in at its latest address. */
const AGAINST_GOOGLE = `FROM wallet_marks m WHERE m.scope_id = ?1 AND m.mark_id <> ?3
  AND m.sign_in = 'email:' || (SELECT email_sub FROM google_addresses WHERE google_sub = ?2 ORDER BY seen_ms DESC, email_sub LIMIT 1)`;
/** What stands against an email sign-in: marks of every Google account that ever showed the address. */
const AGAINST_EMAIL = `FROM google_addresses a JOIN wallet_marks m
  ON m.scope_id = ?1 AND m.sign_in = 'google:' || a.google_sub WHERE a.email_sub = ?2 AND m.mark_id <> ?3`;
const against = (p: Provider): string => (p === 'google' ? AGAINST_GOOGLE : AGAINST_EMAIL);
/** Those marks as one ordered text: what is compared, as a whole, inside the write. */
const setOf = (p: Provider): string => `(SELECT COALESCE(GROUP_CONCAT(k), '') FROM (SELECT k FROM (SELECT m.sign_in || '/' || m.mark_id AS k ${against(p)}) ORDER BY k))`;

const WRITE_GOOGLE = `INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms)
SELECT ?1, 'google:' || ?2, ?3, 'check', ?4, ?6
 WHERE EXISTS (SELECT 1 FROM google_addresses WHERE google_sub = ?2 AND seen_ms > ?4 - 900000) AND ${setOf('google')} = ?5`;
const WRITE_EMAIL = `INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms)
SELECT ?1, 'email:' || ?2, ?3, 'check', ?4, ?6
 WHERE (?7 = 1 OR NOT EXISTS (SELECT 1 FROM wallet_marks WHERE scope_id = ?1 AND no_address = 1 AND sign_in <> ?8)) AND ${setOf('email')} = ?5`;
/**
 * `WRITE_EMAIL` before anything was looked up, in a scope where a wallet may have no mark: only while no Google account is
 * known at the address. One that is known has to be read on NEAR first, mark or not.
 */
const WRITE_EMAIL_UNKNOWN = `${WRITE_EMAIL} AND NOT EXISTS (SELECT 1 FROM google_addresses WHERE email_sub = ?2)`;
/**
 * NEAR unread by the API, and this sign-in has a mark that says "has a wallet": its owner comes in, if nothing stands
 * against it. A mark of its own is written all the same: the old one stays when a sign-in is removed from a wallet, and
 * then it opens a new one, which the other sign-in has to see.
 */
const writeKnown = (p: Provider): string => `INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms)
SELECT ?1, '${p}:' || ?2, ?3, 'check', ?4, ?6
 WHERE EXISTS (SELECT 1 FROM wallet_marks WHERE scope_id = ?1 AND sign_in = '${p}:' || ?2 AND has_wallet = 1) AND ${setOf(p)} = ?5`;
const WRITE_KNOWN = { google: writeKnown('google'), email: writeKnown('email') };
/**
 * One attempt's marks. The index is named because SQLite, which has no statistics here, would rather walk every mark of
 * the scope by the primary key.
 */
const BY_ATTEMPT = 'wallet_marks INDEXED BY wallet_marks_attempt';
/** Right after the write, in the same batch: the marks judged over go, only if this attempt's own mark was written. */
const DROP_OVER = `DELETE FROM ${BY_ATTEMPT} WHERE scope_id = ?1 AND has_wallet = 0 AND mark_id IN (SELECT substr(value, -22) FROM json_each(?2))
   AND sign_in || '/' || mark_id IN (SELECT value FROM json_each(?2)) AND EXISTS (SELECT 1 FROM ${BY_ATTEMPT} WHERE scope_id = ?1 AND mark_id = ?3)`;
/** A mark with no condition: report mode here; staff's copy of the list uses the same rule for `no_address`. */
const WRITE_REPORT = `INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms, no_address)
SELECT ?1, ?2 || ':' || ?3, ?4, 'report', ?5, ?6,
       CASE WHEN ?2 = 'google' AND NOT EXISTS (SELECT 1 FROM google_addresses WHERE google_sub = ?3) THEN 1 ELSE 0 END`;
const RESULT_WALLET = `UPDATE ${BY_ATTEMPT} SET has_wallet = 1 WHERE scope_id = ?1 AND mark_id = ?2`;
const RESULT_NOT_SENT = `DELETE FROM ${BY_ATTEMPT} WHERE scope_id = ?1 AND mark_id = ?2 AND has_wallet = 0 AND how IN ('check', 'report')`;
/** The first time marks of an unknown result, written before ?4, keep another sign-in waiting. */
const FIRST_BLOCKED = `UPDATE wallet_marks SET blocked_ms = ?3
 WHERE scope_id = ?1 AND sign_in IN (SELECT value FROM json_each(?2)) AND has_wallet = 0 AND blocked_ms IS NULL AND at_ms < ?4`;
/** How many attempts of a span of time still have no known result, per scope. */
const COUNT_UNKNOWN = `SELECT scope_id, COUNT(*) AS n FROM wallet_marks INDEXED BY wallet_marks_open
 WHERE has_wallet = 0 AND at_ms >= ?1 AND at_ms < ?2 AND how IN ('check', 'report') GROUP BY scope_id ORDER BY scope_id`;

/** The SQL as the tests run it, statement by statement. */
export const SQL = { WRITE_GOOGLE, WRITE_EMAIL, WRITE_EMAIL_UNKNOWN, DROP_OVER, WRITE_REPORT, RESULT_WALLET, RESULT_NOT_SENT, FIRST_BLOCKED, COUNT_UNKNOWN, WRITE_KNOWN };

/**
 * Google confirmed `emailSubValue` for `googleSub`, asked by a request that started at `seenMs`. Both statements always
 * go together: once an account has an address, no mark of it may still say "address unknown". An older request that
 * lands later never makes the row look newer than it is, nor older.
 */
export const addressStatements = (db: D1Database, googleSub: string, emailSubValue: string, hosted: boolean, seenMs: number): D1PreparedStatement[] => [
  // The latest sighting says whether Google hosts the address, either way; an older request landing later changes nothing.
  db
    .prepare(
      `INSERT INTO google_addresses (google_sub, email_sub, hosted, seen_ms) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (google_sub, email_sub) DO UPDATE SET
         hosted = CASE WHEN excluded.seen_ms >= seen_ms THEN excluded.hosted ELSE hosted END,
         seen_ms = MAX(seen_ms, excluded.seen_ms)`,
    )
    .bind(googleSub, emailSubValue, hosted ? 1 : 0, seenMs),
  db.prepare("UPDATE wallet_marks SET no_address = 0 WHERE sign_in = 'google:' || ?1 AND no_address = 1").bind(googleSub),
];

/** Every Google account that ever showed the address, the latest first. */
export async function googleAccountsAt(db: D1Database, emailSubValue: string): Promise<string[]> {
  const r = await db.prepare('SELECT google_sub FROM google_addresses WHERE email_sub = ?1 ORDER BY seen_ms DESC, google_sub').bind(emailSubValue).all<{ google_sub: string }>();
  return r.results.map((x) => x.google_sub);
}

/** Match records read per verify while the wallet check is off. */
const MAX_HINTS = 4;
/**
 * The Google accounts an email login is judged with while the wallet check isn't on: the scope's own match records, the
 * latest four, and one for an address Google doesn't host only for 180 days. Without the check a wrong one costs its
 * person more than it protects.
 */
export async function hintedAccounts(db: D1Database, scopeId: string, emailSubValue: string, now: number): Promise<string[]> {
  const r = await db
    .prepare('SELECT google_sub FROM email_hints WHERE scope_id = ?1 AND email_sub = ?2 AND (hosted = 1 OR updated_at_ms > ?4) ORDER BY updated_at_ms DESC LIMIT ?3')
    .bind(scopeId, emailSubValue, MAX_HINTS, now - NON_HOSTED_HINT_TTL_MS)
    .all<{ google_sub: string }>();
  return r.results.map((x) => x.google_sub);
}

// ---- marks as they are read ----

interface Mark {
  key: string;
  signIn: string;
  atMs: number;
  tokenEndMs: number;
  hasWallet: boolean;
}
interface MarkRow {
  sign_in: string;
  mark_id: string;
  at_ms: number;
  token_end_ms: number;
  has_wallet: number;
}
const markOf = (r: MarkRow): Mark => ({ key: `${r.sign_in}/${r.mark_id}`, signIn: r.sign_in, atMs: r.at_ms, tokenEndMs: r.token_end_ms, hasWallet: r.has_wallet === 1 });
const MARK_COLUMNS = 'm.sign_in, m.mark_id, m.at_ms, m.token_end_ms, m.has_wallet';

/** What the database says about one of the attempt's sign-ins. */
interface Seen {
  /** The marks against it, as the write compares them. */
  set: string;
  marks: Mark[];
  /** The other sign-ins known at its address, with or without a mark. */
  known: string[];
  /** Google: its address is known and recent enough to open a new wallet. Email: always true. */
  fresh: boolean;
}
interface Snapshot {
  seen: Seen[];
  /** A Google wallet of this scope has no known address (the one being joined left out). */
  noAddress: boolean;
}

/** The Google sign-in whose wallet is joined, as `?8` takes it. */
const joinedGoogle = (req: WalletCheckRequest): string => (req.joins?.provider === 'google' ? signInOf(req.joins) : '');

const READS_PER_SIGN_IN = 4;
function readStatements(db: D1Database, req: WalletCheckRequest): D1PreparedStatement[] {
  return [
    ...req.marks.flatMap(({ provider, sub }) => [
      db.prepare(`SELECT ${setOf(provider)} AS s`).bind(req.scopeId, sub, req.markId),
      db.prepare(`SELECT ${MARK_COLUMNS} ${against(provider)}`).bind(req.scopeId, sub, req.markId),
      provider === 'google'
        ? db.prepare('SELECT email_sub AS sub FROM google_addresses WHERE google_sub = ?1 ORDER BY seen_ms DESC, email_sub LIMIT 1').bind(sub)
        : db.prepare('SELECT google_sub AS sub FROM google_addresses WHERE email_sub = ?1').bind(sub),
      provider === 'google' ? db.prepare('SELECT MAX(seen_ms) AS seen FROM google_addresses WHERE google_sub = ?1').bind(sub) : db.prepare('SELECT NULL AS seen'),
    ]),
    db.prepare('SELECT EXISTS (SELECT 1 FROM wallet_marks WHERE scope_id = ?1 AND no_address = 1 AND sign_in <> ?2) AS x').bind(req.scopeId, joinedGoogle(req)),
  ];
}

function snapshotOf(req: WalletCheckRequest, results: D1Result[], now: number): Snapshot {
  const rows = <T>(i: number): T[] => (results[i]?.results ?? []) as T[];
  return {
    seen: req.marks.map((m, i) => {
      const at = i * READS_PER_SIGN_IN;
      const seenMs = rows<{ seen: number | null }>(at + 3)[0]?.seen ?? null;
      return {
        set: rows<{ s: string }>(at)[0]!.s,
        marks: rows<MarkRow>(at + 1).map(markOf),
        known: rows<{ sub: string }>(at + 2).map((r) => signInOf({ provider: other(m.provider), sub: r.sub })),
        fresh: m.provider === 'email' || (seenMs !== null && seenMs > now - ADDRESS_FRESH_MS),
      };
    }),
    noAddress: rows<{ x: number }>(req.marks.length * READS_PER_SIGN_IN)[0]?.x === 1,
  };
}

// ---- the check ----

const refused = (reason: RefusalReason, more: { method?: Provider; root?: 'passkey'; person?: true } = {}): WalletCheckAnswer => ({ v: 1, result: 'refused', reason, ...more });
type How = 'first' | 'replaced' | 'joined' | 'anyway';
const open = (how: How | 'known', marked = true): WalletCheckAnswer => ({ v: 1, result: 'open', marked, how });

const removeOwn = (deps: Deps, req: { scopeId: string; markId: string }): Promise<unknown> => deps.env.DB.prepare(RESULT_NOT_SENT).bind(req.scopeId, req.markId).run();

/** Takes this attempt's own marks back when it was refused. One that stays only makes the other sign-in wait for the token's end. */
async function removeOwnQuietly(deps: Deps, req: WalletCheckRequest): Promise<void> {
  try {
    await removeOwn(deps, req);
  } catch {
    log({ event: 'wallet_mark_left', outcome: 'error', scopeId: req.scopeId }, 'warn');
  }
}

/**
 * Whether the attempt may open a wallet. Throws only when the database fails (the caller answers 5xx, and the API then
 * opens nothing); anything unsure on NEAR, or not finished in time, is `unavailable`.
 */
export async function walletCheck(deps: Deps, times: StepTimes | undefined, req: WalletCheckRequest): Promise<WalletCheckAnswer> {
  if (req.mode === 'report') return report(deps, times, req);
  if (req.mode === 'trial') return trial(deps, times, req);
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), WALLET_CHECK_ANSWER_MS)));
  const work = decide(deps, times, req, stop.signal);
  try {
    const answer = await Promise.race([work, late]);
    if (answer) return answer;
    // Out of time: the answer is no, so whatever the work still writes is taken back once it has finished.
    stop.abort();
    deps.waitUntil(work.then(() => undefined, () => undefined).then(() => removeOwnQuietly(deps, req)));
    return refused('unavailable');
  } catch (err) {
    // A write that failed may still have landed. Not one that broke a constraint: the database took none of it, and the
    // mark under this id is then another request's.
    if (!/constraint/iu.test(err instanceof Error ? err.message : '')) deps.waitUntil(removeOwnQuietly(deps, req));
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function decide(deps: Deps, times: StepTimes | undefined, req: WalletCheckRequest, signal: AbortSignal): Promise<WalletCheckAnswer> {
  const db = deps.env.DB;
  const now = deps.now();
  /** Nobody has to be asked "Used Google here before?": the person said "No", or no new wallet would open. */
  let noQuestion = req.noGoogleHere;
  const batch = <T>(statements: D1PreparedStatement[], take: (r: D1Result[]) => T): Promise<T> => timed(times, 'marks', async () => take(await db.batch(statements)));
  const read = (): Promise<Snapshot> => batch(readStatements(db, req), (r) => snapshotOf(req, r, now));
  /**
   * The write on the judged sets, with the marks that are over; passed only if every sign-in's own mark was written.
   * `unknown`: nothing was judged, so an email sign-in passes only while no Google account is known at its address.
   */
  const write = async (sets: readonly string[], over: readonly string[], unasked: boolean, unknown = false): Promise<Looked> => {
    const writes = req.marks.map((m, i) => {
      const base = [req.scopeId, m.sub, req.markId, now, sets[i]!, m.tokenEndMs] as const;
      return m.provider === 'google' ? db.prepare(WRITE_GOOGLE).bind(...base) : db.prepare(unknown ? WRITE_EMAIL_UNKNOWN : WRITE_EMAIL).bind(...base, unasked ? 1 : 0, joinedGoogle(req));
    });
    const drop = over.length > 0 ? [db.prepare(DROP_OVER).bind(req.scopeId, JSON.stringify(over), req.markId)] : [];
    const r = await batch([...writes, ...drop, ...readStatements(db, req)], (x) => x);
    const wrote = r.slice(0, writes.length).filter((x) => x.meta.changes === 1).length;
    if (wrote > 0 && wrote < writes.length) await removeOwnQuietly(deps, req);
    return { passed: wrote === writes.length, after: snapshotOf(req, r.slice(writes.length + drop.length), now) };
  };

  // NEAR couldn't be read by the API. Only a wallet we know of, with no mark of the other sign-in against it, lets its
  // owner in without the check; the check itself lets in whoever has a wallet on NEAR. A login that joins an account always
  // goes through it, since it writes something new.
  if (req.unread && !req.joins) {
    const m = req.marks[0]!;
    const r = await timed(times, 'marks', () => db.prepare(WRITE_KNOWN[m.provider]).bind(req.scopeId, m.sub, req.markId, now, '', m.tokenEndMs).run());
    if (r.meta.changes === 1) return open('known');
  }

  // The usual new person has nothing to be judged against, so the write is tried before anything is looked up: one trip,
  // nothing read on NEAR. It passes exactly where looking first would have ended in the same write: no mark against the
  // sign-in, nobody to ask, and (where a wallet may have no mark) no other sign-in known at the address. That last one
  // never holds for a Google sign-in, whose own address names one. If it doesn't pass, nothing was written, and the same
  // trip has read what the judgement needs. Two sign-ins are looked up first: one mark written and the other not would
  // have to be taken back.
  const writeFirst = req.marks.length === 1 && (req.complete || req.marks[0]!.provider === 'email') ? () => write([''], [], noQuestion, !req.complete) : null;
  let state: Snapshot;
  if (writeFirst) {
    const first = await writeFirst();
    if (first.passed) return open('first');
    state = first.after;
  } else {
    state = await read();
  }

  // At most two judgements, and one more turn when only the address was late.
  const calls = { left: MAX_NEAR_CALLS };
  for (let judged = 0, turn = 0; turn < 4 && !signal.aborted; turn++) {
    if (state.seen.some((s) => !s.fresh)) {
      // Looked for with that same first write, where there is one: it passes in the very trip that finds the address.
      const waited = await timed(times, 'address', () => waitForAddress(writeFirst ?? (async () => ({ passed: false, after: await read() })), state, signal));
      if (waited.passed) return open('first');
      if (waited.after.seen.some((s) => !s.fresh)) return refused('no_address');
      state = waited.after;
    }
    // In a scope where a wallet may have no mark, every sign-in known at the address is read on NEAR too.
    const others = state.seen.map((s) => othersOf(s, req.complete));
    let how: How = 'first';
    let over: string[] = [];
    let intoOwn: boolean | null = null;
    let member = false;
    if (others.some((o) => o.size > 0)) {
      if (judged++ >= 2) break;
      const verdict = await timed(times, 'identities', () => judgeOthers(deps, req, others, calls, signal));
      if (verdict.kind === 'known') return open('known', false);
      if (verdict.kind === 'refused') return verdict.waiting ? { ...verdict.answer, ...(await firstTimeBlocked(deps, times, req.scopeId, verdict.waiting)) } : verdict.answer;
      how = verdict.how;
      over = verdict.over;
      intoOwn = verdict.intoOwn;
      member = verdict.member;
    }
    // Nothing stands against the email sign-in itself, but a Google wallet here has no known address: ask the person,
    // unless this login goes into the wallet that very email sign-in already has. No new one opens then, whatever the
    // other Google wallet is. Nor is an active member asked, whom the API couldn't read: that is a wallet's owner. One
    // removed in the last second or two would open a new wallet unasked; WRITE_KNOWN accepts the same of a removed
    // sign-in at any time. Only for this judgement: unlike a wallet of its own, a membership can end before the next.
    if (state.noAddress && !noQuestion && !member && req.marks.some((m) => m.provider === 'email')) {
      if (joinsItsEmail(req)) {
        intoOwn ??= await timed(times, 'identities', () => readIntoOwn(deps, req, calls, signal));
        if (intoOwn === null) return refused('unavailable');
      }
      if (!intoOwn) return refused('google_unknown');
      noQuestion = true;
    }
    if (signal.aborted) break;
    const { passed, after } = await write(state.seen.map((s) => s.set), over, noQuestion || member);
    if (passed) {
      // A sign-in that appeared at the address since NEAR was read, in a scope where it may have a wallet without a mark.
      const missed = !req.complete && after.seen.some((s, i) => s.known.some((k) => !others[i]!.has(k)));
      if (!missed) return open(how);
      await removeOwnQuietly(deps, req);
    }
    state = after;
  }
  return refused('unavailable');
}

/** What the database says, and whether the attempt's marks were written in the same trip. */
interface Looked {
  passed: boolean;
  after: Snapshot;
}

/** Google's answer about the address may still be on its way: look again for up to a second. */
async function waitForAddress(look: () => Promise<Looked>, from: Snapshot, signal: AbortSignal): Promise<Looked> {
  let last: Looked = { passed: false, after: from };
  for (let waited = 0; waited < ADDRESS_WAIT_MS; waited += ADDRESS_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, ADDRESS_POLL_MS));
    // Out of time meanwhile: nothing more is looked for, and nothing written.
    if (signal.aborted) break;
    last = await look();
    if (last.passed || last.after.seen.every((s) => s.fresh)) break;
  }
  return last;
}

/** The other sign-ins to judge, each with its marks. */
function othersOf(s: Seen, complete: boolean): Map<string, Mark[]> {
  const out = new Map<string, Mark[]>(complete ? [] : s.known.map((k) => [k, []]));
  for (const m of s.marks) out.set(m.signIn, [...(out.get(m.signIn) ?? []), m]);
  return out;
}

/** The first time a mark of an unknown result keeps another sign-in waiting (counted as one person held up). */
async function firstTimeBlocked(deps: Deps, times: StepTimes | undefined, scopeId: string, signIns: readonly string[]): Promise<{ person?: true }> {
  const now = deps.now();
  const r = await timed(times, 'marks', () =>
    deps.env.DB.prepare(FIRST_BLOCKED)
      .bind(scopeId, JSON.stringify(signIns), now, now - UNKNOWN_AFTER_MS)
      .run(),
  );
  return r.meta.changes > 0 ? { person: true } : {};
}

// ---- judging the other sign-ins on NEAR ----

type Verdict =
  | { kind: 'refused'; answer: WalletCheckAnswer; waiting?: string[] }
  | { kind: 'pass'; how: How; over: string[]; intoOwn: boolean; member: boolean }
  /** The sign-in itself has its wallet already: nothing new is opened. */
  | { kind: 'known' };

/** One other sign-in's standing, the first that fits. `unproved`: over by our clock, still to be proved by a block. */
type One = 'unavailable' | 'link_pending' | 'has_wallet' | 'in_use' | 'unproved' | 'joined' | 'anyway' | 'replaced' | 'first';

const splitSignIn = (s: string): SignIn => {
  const i = s.indexOf(':');
  return { provider: s.slice(0, i) as Provider, sub: s.slice(i + 1) };
};

/** The login joins the account of its own email sign-in. */
const joinsItsEmail = (req: WalletCheckRequest): boolean => req.joins?.provider === 'email' && req.marks.some((m) => signInOf(m) === signInOf(req.joins!));

/**
 * NEAR shows that a sign-in has a wallet of its own, which it keeps for good. A mark is not enough: it also says "has a
 * wallet" of a sign-in that only reached another one's and was removed from it since.
 */
const hasOwnWallet = (i: Side['identity']): boolean => i.status === 'own' && i.opened;

/** Whether the login goes into the wallet its email sign-in has, read on both providers; null: no certain answer. */
async function readIntoOwn(deps: Deps, req: WalletCheckRequest, calls: { left: number }, signal: AbortSignal): Promise<boolean | null> {
  const { provider, sub } = req.joins!;
  calls.left -= standingsCalls(1, false);
  if (calls.left < 0) return null;
  try {
    const { standings } = await deps.chain.standingsOnBoth(req.scopeId, [{ provider, sub }], { atBlock: false, signal });
    const identity = (standings[0] as Standing).identity;
    return identity.key === toHex(identityKey(req.scopeId, provider, sub)) ? hasOwnWallet(identity) : null;
  } catch (err) {
    if (err instanceof ChainUnavailable) return null;
    throw err;
  }
}

async function judgeOthers(deps: Deps, req: WalletCheckRequest, others: readonly Map<string, Mark[]>[], calls: { left: number }, signal: AbortSignal): Promise<Verdict> {
  const now = deps.now();
  const all = new Set(others.flatMap((o) => [...o.keys()]));
  const inRequest = new Set(req.marks.map(signInOf));
  if ([...all].filter((k) => !inRequest.has(k)).length > MAX_OTHERS) return { kind: 'refused', answer: refused('unavailable') };
  const signIns = new Set([...inRequest, ...all]).size;
  const once = async (atBlock: boolean): Promise<Verdict | 'unproved'> => {
    calls.left -= standingsCalls(signIns, atBlock);
    return calls.left < 0 ? { kind: 'refused', answer: refused('unavailable') } : judgeOnce(deps, req, others, inRequest, now, atBlock, signal);
  };
  // A block's time is needed only to prove that a token has ended, and is one more trip. A sign-in known to have a wallet
  // is first read without it, if the calls allow a second read: NEAR nearly always shows that wallet.
  const ended = others.flatMap((o) => [...o].filter(([k, marks]) => !inRequest.has(k) && marks.length > 0 && marks.every((m) => m.tokenEndMs <= now)).map(([, marks]) => marks));
  const needsProof = ended.some((marks) => !marks.some((m) => m.hasWallet)) || (ended.length > 0 && standingsCalls(signIns, false) + standingsCalls(signIns, true) > calls.left);
  try {
    const first = await once(needsProof);
    return first === 'unproved' ? ((await once(true)) as Verdict) : first;
  } catch (err) {
    if (err instanceof ChainUnavailable) return { kind: 'refused', answer: refused('unavailable') };
    throw err;
  }
}

async function judgeOnce(
  deps: Deps,
  req: WalletCheckRequest,
  others: readonly Map<string, Mark[]>[],
  inRequest: ReadonlySet<string>,
  now: number,
  atBlock: boolean,
  signal: AbortSignal,
): Promise<Verdict | 'unproved'> {
  const names = [...new Set([...inRequest, ...others.flatMap((o) => [...o.keys()])])];
  const { standings, finalMs } = await deps.chain.standingsOnBoth(req.scopeId, names.map(splitSignIn), { atBlock, signal });
  const sides = new Map<string, Side>();
  names.forEach((name, i) => {
    const s = standings[i] as Standing;
    const who = splitSignIn(name);
    // The key each answer reports must be this sign-in's own: an answer about another identity decides nothing.
    if (s.identity.key !== toHex(identityKey(req.scopeId, who.provider, who.sub))) throw new ChainUnavailable('get_identity: another identity');
    if (s.identity.status !== 'own' && !s.identity.root) throw new ChainUnavailable('get_identity: a member without a root');
    sides.set(name, { sub: who.sub, identity: s.identity, account: s.account });
  });
  // A wallet of its own is for good. A member of an account may have been removed from it a second ago, which the final
  // block doesn't show yet, and then opens a new wallet. The API asks about a member only then, or when it couldn't read
  // NEAR: so if it did read it, the two differ, and there is no certain answer for a second or two.
  const alone = req.marks.length === 1 && !req.joins ? sides.get(signInOf(req.marks[0]!))!.identity : null;
  if (alone && hasOwnWallet(alone)) return { kind: 'known' };
  const member = alone?.status === 'member';
  if (member && !req.unread) return { kind: 'refused', answer: refused('unavailable') };

  const joinsKey = req.joins ? toHex(identityKey(req.scopeId, req.joins.provider, req.joins.sub)) : null;
  const found: { one: One; name: string; marks: Mark[]; passkey: boolean; record: boolean }[] = [];
  req.marks.forEach((m, i) => {
    const own = sides.get(signInOf(m))!;
    for (const [name, marks] of others[i]!) {
      const them = sides.get(name)!;
      const google = m.provider === 'google' ? own : them;
      const email = m.provider === 'google' ? them : own;
      const one = judgeOne({ own, them, marks, joinsKey, inRequest: inRequest.has(name), finalMs, now, scopeId: req.scopeId, judged: () => judge(req.scopeId, google, email) });
      found.push({ one, name, marks, passkey: (them.identity.root ?? them.account?.root)?.provider === PASSKEY_PROVIDER, record: them.account !== null });
    }
  });
  const having = (one: One) => found.filter((f) => f.one === one);
  const methodOf = (name: string): Provider => splitSignIn(name).provider;
  if (having('unavailable').length > 0) return { kind: 'refused', answer: refused('unavailable') };
  // Whatever stands against a member whom the API couldn't read is no reason to send its owner to another wallet.
  if (member && having('link_pending').length + having('has_wallet').length + having('in_use').length > 0) return { kind: 'refused', answer: refused('unavailable') };
  if (having('link_pending').length > 0) return { kind: 'refused', answer: refused('link_pending') };
  const [wallet] = having('has_wallet');
  if (wallet) return { kind: 'refused', answer: refused('has_wallet', { method: methodOf(wallet.name), ...(wallet.passkey ? { root: 'passkey' } : {}) }) };
  const waiting = having('in_use');
  if (waiting.length > 0) return { kind: 'refused', answer: refused('in_use', { method: methodOf(waiting[0]!.name) }), waiting: waiting.map((f) => f.name) };
  if (having('unproved').length > 0) return 'unproved';
  const how = (['joined', 'anyway', 'replaced'] as const).find((h) => having(h).length > 0) ?? 'first';
  // The marks of a sign-in with an account record stay, though they are over: where a wallet may have no mark, such a
  // record without one is never a certain answer, so dropping them would refuse this person's next attempt for good.
  return {
    kind: 'pass',
    how,
    over: having('replaced').flatMap((f) => (f.record ? [] : f.marks.filter((x) => !x.hasWallet).map((x) => x.key))),
    intoOwn: joinsItsEmail(req) && hasOwnWallet(sides.get(signInOf(req.joins!))!.identity),
    member,
  };
}

function judgeOne(c: { own: Side; them: Side; marks: readonly Mark[]; joinsKey: string | null; inRequest: boolean; finalMs: number | null; now: number; scopeId: string; judged: () => Judgement }): One {
  const { own, them } = c;
  const root = rootIk(c.scopeId, them);
  // A link takes up to a day to become active: its login has ended long before, and there is no wallet to see yet.
  if (own.identity.status === 'pending') return 'link_pending';
  if (them.identity.status === 'pending') {
    // A member's own account is no proof: removed a moment ago, it would open a wallet beside the one waited for.
    const sameAccount = own.identity.status === 'own' && (root === c.joinsKey || root === rootIk(c.scopeId, own));
    return sameAccount && !c.inRequest ? waitsForSameAccount(c) : 'link_pending';
  }
  const rootWithMembers = them.identity.status === 'own' && them.account !== null && them.account.members.length > 0;
  if (reaches(them.identity) || rootWithMembers) {
    // The same account: the one this login joins, or the one both sign-ins are in.
    const passes = root === c.joinsKey || root === rootIk(c.scopeId, own) ? 'joined' : c.judged().decision === 'unlinked' ? 'anyway' : null;
    if (!passes) return 'has_wallet';
    return them.identity.status === 'member' ? ifStillMember(c, passes) : passes;
  }
  // No wallet to see. This login's own two sign-ins never stand against each other: they end in one account or nowhere.
  if (c.inRequest) return 'joined';
  if (c.marks.length === 0) return them.account === null ? 'first' : 'unavailable';
  const end = Math.max(...c.marks.map((m) => m.tokenEndMs));
  // Our own clock may only say "not yet"; that a token has ended is the word of a final block's time, on both providers,
  // and the reads above were made at that very block.
  if (end > c.now) return 'in_use';
  if (c.finalMs === null) return 'unproved';
  if (c.finalMs <= end) return 'in_use';
  // An account record without members and without a wallet (a link proposed, then cancelled) is as empty as none: only a
  // new token of that sign-in could make something of it. A login with one leaves a mark of its own; adding a sign-in to the
  // account (`/v1/link`) leaves none for the account's side, so the API refuses that while this side has no wallet.
  return root === c.joinsKey ? 'joined' : 'replaced';
}

/**
 * The other sign-in waits to join the very account this attempt joins or opens: both end in one wallet. If its link is
 * cancelled, it meets this attempt's mark, or what became of it. What must not be under way is a login of its own, checked
 * before its link was there or right after it was cancelled (the final block may not show that yet). It would have left a
 * mark. The link itself leaves one too, and which is which can't be told: a single mark is the link's if a block later than
 * the mark still shows the sign-in waiting; with more, every token must have ended.
 */
function waitsForSameAccount(c: { marks: readonly Mark[]; finalMs: number | null; now: number }): One {
  if (c.marks.length === 0) return 'joined';
  const single = c.marks.length === 1;
  const after = single ? c.marks[0]!.atMs + CLOCK_MARGIN_MS : Math.max(...c.marks.map((m) => m.tokenEndMs));
  if (!single && after > c.now) return 'in_use';
  if (c.finalMs === null) return 'unproved';
  return c.finalMs > after ? 'joined' : 'in_use';
}

/**
 * The other sign-in doesn't stand in the way because it is an active member: of the very account, or of one this sign-in
 * was removed from. If it was removed itself a moment ago, the final block doesn't show that yet, and a login of its own
 * may be under way: that one left a mark, later than its removal and so later than the block. A member's usual logins
 * leave none.
 */
function ifStillMember(c: { marks: readonly Mark[]; finalMs: number | null }, passes: 'joined' | 'anyway'): One {
  if (c.marks.length === 0) return passes;
  if (c.finalMs === null) return 'unproved';
  return c.finalMs > Math.max(...c.marks.map((m) => m.atMs)) + CLOCK_MARGIN_MS ? passes : 'in_use';
}

// ---- report ----

/** Report only: the mark is always written, nobody is refused, and the answer says what the check would have said, from the marks alone. */
async function report(deps: Deps, times: StepTimes | undefined, req: WalletCheckRequest): Promise<WalletCheckAnswer> {
  const db = deps.env.DB;
  const now = deps.now();
  const writes = req.marks.map((m) => db.prepare(WRITE_REPORT).bind(req.scopeId, m.provider, m.sub, req.markId, now, m.tokenEndMs));
  const joinsItsWallet = db.prepare('SELECT ?3 AND EXISTS (SELECT 1 FROM wallet_marks WHERE scope_id = ?1 AND sign_in = ?2 AND has_wallet = 1) AS x').bind(req.scopeId, req.joins ? signInOf(req.joins) : '', joinsItsEmail(req) ? 1 : 0);
  const r = await timed(times, 'marks', () => db.batch([...writes, ...readStatements(db, req), joinsItsWallet]));
  const state = snapshotOf(req, r.slice(writes.length), now);
  const same = new Set([...req.marks.map(signInOf), ...(req.joins ? [signInOf(req.joins)] : [])]);
  const marks = state.seen.flatMap((s) => s.marks).filter((m) => !same.has(m.signIn));
  const waiting = marks.filter((m) => !m.hasWallet && m.tokenEndMs > now);
  const answer = { v: 1, result: 'open', marked: true, how: 'first' } as const;
  if (marks.some((m) => m.hasWallet)) return { ...answer, would: 'has_wallet' };
  if (waiting.length > 0) return { ...answer, would: 'in_use', ...(await firstTimeBlocked(deps, times, req.scopeId, [...new Set(waiting.map((m) => m.signIn))])) };
  if (state.seen.some((s) => !s.fresh)) return { ...answer, would: 'no_address' };
  // Nor would anybody be asked who joins the wallet their email sign-in has; here a mark says so, where `on` reads NEAR.
  const hasIt = (r.at(-1)!.results as { x: number }[])[0]?.x === 1;
  if (state.noAddress && !req.noGoogleHere && !hasIt && req.marks.some((m) => m.provider === 'email')) return { ...answer, would: 'google_unknown' };
  return answer;
}

/**
 * Beside a sign-in that `report` has let in: whether `on` would have had an answer for it, in time. It reads what `on`
 * would read on NEAR and writes nothing. No sign-in waits for it, and it says one thing only: `unavailable`.
 */
async function trial(deps: Deps, times: StepTimes | undefined, req: WalletCheckRequest): Promise<WalletCheckAnswer> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), WALLET_CHECK_ANSWER_MS)));
  const work = couldAnswer(deps, times, req, stop.signal);
  try {
    const could = await Promise.race([work, late]);
    return { v: 1, result: 'open', marked: false, how: 'first', ...(could ? {} : { would: 'unavailable' as const }) };
  } finally {
    if (timer !== null) clearTimeout(timer);
    stop.abort();
    work.catch(() => undefined);
  }
}

/** Whether the first judgement of `decide` would have ended in an answer, whichever; false: "unavailable". */
async function couldAnswer(deps: Deps, times: StepTimes | undefined, req: WalletCheckRequest, signal: AbortSignal): Promise<boolean> {
  const db = deps.env.DB;
  const known = db.prepare('SELECT EXISTS (SELECT 1 FROM wallet_marks WHERE scope_id = ?1 AND sign_in = ?2 AND has_wallet = 1) AS x').bind(req.scopeId, signInOf(req.marks[0]!));
  const r = await timed(times, 'marks', () => db.batch([...readStatements(db, req), known]));
  const state = snapshotOf(req, r, deps.now());
  // As WRITE_KNOWN: its owner comes in without NEAR.
  if (req.unread && !req.joins && state.seen[0]!.set === '' && (r.at(-1)!.results as { x: number }[])[0]?.x === 1) return true;
  // Refused for the missing address, before anything is read.
  if (state.seen.some((s) => !s.fresh)) return true;
  const calls = { left: MAX_NEAR_CALLS };
  const others = state.seen.map((s) => othersOf(s, req.complete));
  let intoOwn: boolean | null = null;
  if (others.some((o) => o.size > 0)) {
    const verdict = await timed(times, 'identities', () => judgeOthers(deps, req, others, calls, signal));
    if (verdict.kind === 'refused') return !(verdict.answer.result === 'refused' && verdict.answer.reason === 'unavailable');
    if (verdict.kind === 'known' || verdict.member) return true;
    intoOwn = verdict.intoOwn;
  }
  if (!state.noAddress || req.noGoogleHere || !joinsItsEmail(req) || intoOwn !== null) return true;
  return (await timed(times, 'identities', () => readIntoOwn(deps, req, calls, signal))) !== null;
}

// ---- google-match: what the marks say beside NEAR ----

/** The marks of the email sign-in in a scope, for google-match (which writes none). */
export const emailMarksStatement = (db: D1Database, scopeId: string, emailSubValue: string): D1PreparedStatement =>
  db.prepare(`SELECT ${MARK_COLUMNS} FROM wallet_marks m WHERE m.scope_id = ?1 AND m.sign_in = 'email:' || ?2`).bind(scopeId, emailSubValue);

export type MatchCheck = 'clear' | 'match' | 'in_use' | 'pending' | 'unsure';

/** How the check would most likely answer a Google sign-in, for the window only: the login's own check decides. */
export function matchCheck(decision: Judgement['decision'], markRows: readonly unknown[], now: number): MatchCheck {
  if (decision === 'pending') return 'pending';
  if (decision === 'case_a') return 'match';
  if (decision !== 'none') return 'clear';
  const live = (markRows as MarkRow[]).map(markOf).filter((m) => m.tokenEndMs > now);
  // A wallet we know of that NEAR doesn't show yet: its login has only just ended.
  if (live.some((m) => m.hasWallet)) return 'unsure';
  return live.length > 0 ? 'in_use' : 'clear';
}

// ---- how a login ended ----

export async function walletResult(deps: Deps, req: WalletResultRequest): Promise<void> {
  if (req.outcome === 'not_sent') await removeOwn(deps, req);
  else await deps.env.DB.prepare(RESULT_WALLET).bind(req.scopeId, req.markId).run();
}

// ---- wallets from before the check ----

/** A directory mark's id comes from its sign-in, so importing the same wallet again adds nothing. */
export const directoryMarkId = (signIn: string): string => base64UrlEncode(sha256(utf8(`hana-id/directory-mark/v1/${signIn}`))).slice(0, 22);

/**
 * The wallet directory's sign-ins: each gets a mark that says "has a wallet", and a Google one its address if we know it.
 * The user directory's address counts whenever it was seen later than the one kept here: an address changed at Google
 * while only the directory was being written would otherwise stay unknown, and email at it would open a second wallet.
 */
export async function walletImport(deps: Deps, req: WalletImportRequest): Promise<WalletImportAnswer> {
  const db = deps.env.DB;
  const now = deps.now();
  const statements: D1PreparedStatement[] = [];
  const googleSubs = [...new Set(req.signIns.filter((s) => s.provider === 'google').map((s) => s.sub))];
  if (googleSubs.length > 0) {
    const { results } = await db
      .prepare(
        `SELECT sub, email, hosted, last_seen_ms FROM user_emails WHERE provider = 'google' AND email_verified = 1 AND sub IN (SELECT value FROM json_each(?1))
           AND NOT EXISTS (SELECT 1 FROM google_addresses a WHERE a.google_sub = user_emails.sub AND a.seen_ms >= user_emails.last_seen_ms)`,
      )
      .bind(JSON.stringify(googleSubs))
      .all<{ sub: string; email: string; hosted: number; last_seen_ms: number }>();
    if (results.length > 0) {
      const keys = await deps.keys();
      for (const row of results) {
        const r = normalizeEmail(row.email);
        if (r.ok) statements.push(...addressStatements(db, row.sub, await emailSub(keys.sub, r.email), row.hosted === 1, row.last_seen_ms));
      }
    }
  }
  const signIns = req.signIns.map((s) => ({ scope: s.scopeId, signIn: signInOf(s), markId: directoryMarkId(signInOf(s)) }));
  const list = JSON.stringify(signIns);
  const added = statements.length;
  statements.push(
    db
      .prepare(
        `INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms, has_wallet, no_address)
         SELECT j.value ->> 'scope', j.value ->> 'signIn', j.value ->> 'markId', 'directory', ?2, 0, 1,
                CASE WHEN j.value ->> 'signIn' GLOB 'google:*' AND NOT EXISTS (SELECT 1 FROM google_addresses WHERE google_sub = substr(j.value ->> 'signIn', 8)) THEN 1 ELSE 0 END
           FROM json_each(?1) j
          WHERE NOT EXISTS (SELECT 1 FROM wallet_marks m WHERE m.scope_id = j.value ->> 'scope' AND m.sign_in = j.value ->> 'signIn')
         ON CONFLICT DO NOTHING`,
      )
      .bind(list, now),
    // Not only the ones added just now: the answer to an earlier call may never have arrived, and then the same sign-ins
    // come again. Any other mark means that the check, or the list, knew of the sign-in.
    db
      .prepare(
        `SELECT j.key AS i FROM json_each(?1) j
          WHERE NOT EXISTS (SELECT 1 FROM wallet_marks m WHERE m.scope_id = j.value ->> 'scope' AND m.sign_in = j.value ->> 'signIn' AND m.how <> 'directory') ORDER BY j.key`,
      )
      .bind(list),
    db.prepare("UPDATE wallet_marks SET has_wallet = 1 WHERE has_wallet = 0 AND (scope_id, sign_in) IN (SELECT value ->> 'scope', value ->> 'signIn' FROM json_each(?1))").bind(list),
    db.prepare(COUNT_UNKNOWN).bind(req.countFromMs, req.countToMs),
  );
  const r = await db.batch(statements);
  return {
    v: 1,
    unmarked: (r[added + 1]!.results as { i: number }[]).map((x) => x.i),
    unknown: (r[added + 3]!.results as { scope_id: string; n: number }[]).map((x) => ({ scopeId: x.scope_id, count: x.n })),
  };
}
