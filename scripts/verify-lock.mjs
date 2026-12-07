// The machine-wide lock around `pnpm verify` (D413's dated line of 2026-12-07; docs/operations.md "CI and git"): one
// verify run at a time across every checkout and worktree of this clone, the others waiting their turn, first come
// first served. Several runs side by side loaded the dev Mac to load averages of 50 to 150, and timing tests failed by
// chance.
//
// Where: `<git common dir>/hana-verify-lock/`, inside git's own directory as the --full stamps are (verify-stamp.mjs):
// every worktree of the clone shares it and already writes there, an unrelated clone has its own, nothing in it is part
// of a working tree or ever committed, and it doesn't depend on TMPDIR, which can differ between the sandboxes the
// agents run in. In it:
//
//   lock              the holder: { pid, cwd, label, since, token }. Taken atomically: the record is written to a
//                     file of its own, then hard-linked to `lock` (link(2) fails if `lock` exists), so `lock` is never
//                     seen half-written. Removed by its holder at exit (normal, failure, SIGINT, SIGTERM, SIGHUP).
//   queue/<ticket>    one file per run waiting or about to take the lock, named by its arrival time: only the earliest
//                     live ticket may take a free lock, so nobody waits forever behind later arrivals.
//   takeover          held for a moment while a dead or stale holder's lock is removed, so two waiters never both
//                     remove it (and the second remove the first's new lock).
//
// A holder whose process is gone, or that has held the lock longer than HANA_VERIFY_LOCK_STALE_MIN (45) minutes, is
// taken over with a printed note. A waiter gives up after HANA_VERIFY_LOCK_WAIT_MIN (60) minutes with exit code 75.
// HANA_VERIFY_NO_LOCK=1 or `--no-lock` runs without the lock. No dependencies beyond Node's standard library.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/** The folder under git's common directory. */
export const LOCK_FOLDER = 'hana-verify-lock';
/** Set to 1 (or true, yes) to run without the lock. */
export const SKIP_ENV = 'HANA_VERIFY_NO_LOCK';
/** Minutes after which a live holder's lock counts as stale and is taken over. */
export const STALE_ENV = 'HANA_VERIFY_LOCK_STALE_MIN';
/** Minutes a run waits for the lock before it gives up. */
export const WAIT_ENV = 'HANA_VERIFY_LOCK_WAIT_MIN';
export const DEFAULT_STALE_MIN = 45;
export const DEFAULT_WAIT_MIN = 60;
/** verify's exit code when it gave up waiting (EX_TEMPFAIL: nothing failed, try again later). */
export const WAIT_EXIT_CODE = 75;
/** How often a waiter looks at the lock, and how often it says it is still waiting. */
export const POLL_MS = 2_000;
export const NOTICE_MS = 60_000;
/** A `takeover` file older than this was left by a process that died in the middle of a takeover. */
export const TAKEOVER_STALE_MS = 60_000;

/** The lock's folder for the checkout at `root`: under its git common dir (shared by every worktree), or null outside
 * a git checkout. */
export function lockDir(root) {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  const c = r.status === 0 ? r.stdout.trim() : '';
  if (!c) return null;
  let dir = isAbsolute(c) ? c : resolve(root, c);
  try {
    dir = realpathSync(dir);
  } catch {
    // as given
  }
  return join(dir, LOCK_FOLDER);
}

/** Whether `env` asks to skip the lock. */
export function skipRequested(env = process.env) {
  return /^(?:1|true|yes)$/iu.test((env[SKIP_ENV] ?? '').trim());
}

/**
 * The limits from the environment, in ms. Throws on a value that isn't a number of minutes (the wait may be 0: give up
 * at once; the stale limit must be more).
 *
 * @returns {{ staleMs: number, maxWaitMs: number }}
 */
export function lockLimits(env = process.env) {
  const minutes = (name, dflt, zero) => {
    const v = (env[name] ?? '').trim();
    if (v === '') return dflt * 60_000;
    const n = Number(v);
    if (!/^\d+(?:\.\d+)?$/u.test(v) || !(n > 0 || (zero && n === 0))) {
      throw new Error(`${name} must be a ${zero ? 'number of minutes (0 or more)' : 'positive number of minutes'}, not ${JSON.stringify(env[name])}`);
    }
    return n * 60_000;
  };
  // A wait of 0: give up at once when the lock is taken.
  return { staleMs: minutes(STALE_ENV, DEFAULT_STALE_MIN, false), maxWaitMs: minutes(WAIT_ENV, DEFAULT_WAIT_MIN, true) };
}

/** Whether process `pid` is alive on this machine (EPERM: alive, another user's). */
export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

const fmtWait = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`);
const fmtMin = (ms) => `${Math.round((ms / 60_000) * 100) / 100} min`;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/u, 'Z');

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return e?.code === 'ENOENT' ? null : { unreadable: true };
  }
}

function unlinkQuiet(path) {
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Writes `record` to `target` atomically and only if `target` doesn't exist: true when this call made it. */
function createExclusive(target, record) {
  const tmp = `${target}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o644 });
  try {
    linkSync(tmp, target);
    return true;
  } catch (e) {
    if (e?.code === 'EEXIST') return false;
    throw e;
  } finally {
    unlinkQuiet(tmp);
  }
}

/** Who holds the lock, for the waiting lines. */
export function describeHolder(h, now) {
  if (!h || h.unreadable || Number.isNaN(Date.parse(h.since))) return 'an unreadable lock file';
  return `pid ${h.pid} in ${h.cwd}${h.label ? ` (${h.label})` : ''} since ${iso(Date.parse(h.since))} (${fmtWait(Math.max(0, now - Date.parse(h.since)))} ago)`;
}

/**
 * Why the holder's lock may be taken over, or null while it holds.
 *
 * @param {object | null} h the lock's record
 * @param {{ now: number, staleMs: number, isAlive: (pid: number) => boolean }} o
 */
export function staleReason(h, { now, staleMs, isAlive }) {
  if (!h) return null;
  if (h.unreadable || !Number.isSafeInteger(h.pid) || Number.isNaN(Date.parse(h.since))) return 'its lock file is unreadable';
  if (!isAlive(h.pid)) return 'its process is gone';
  if (now - Date.parse(h.since) > staleMs) return `it has held the lock for over ${fmtMin(staleMs)} (${STALE_ENV})`;
  return null;
}

/**
 * Takes the verify lock in `dir`, waiting for its turn. Prints nothing when the lock is free at once.
 *
 * @param {{ dir: string, cwd: string, label?: string, pid?: number, now?: () => number,
 *   sleep?: (ms: number) => Promise<void>, isAlive?: (pid: number) => boolean, log?: (line: string) => void,
 *   staleMs?: number, maxWaitMs?: number, pollMs?: number, noticeMs?: number, onExit?: boolean }} o
 *   onExit: remove the ticket and the lock when the process exits or is stopped by a signal (verify's own use;
 *   the tests that run in one process leave it off and call release())
 * @returns {Promise<{ ok: true, release: () => void, waitedMs: number } | { ok: false, message: string, waitedMs: number }>}
 */
export async function acquireLock({
  dir,
  cwd,
  label = '',
  pid = process.pid,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  isAlive = pidAlive,
  log = (line) => console.log(line),
  staleMs = DEFAULT_STALE_MIN * 60_000,
  maxWaitMs = DEFAULT_WAIT_MIN * 60_000,
  pollMs = POLL_MS,
  noticeMs = NOTICE_MS,
  onExit = false,
}) {
  const queue = join(dir, 'queue');
  mkdirSync(queue, { recursive: true });
  const lockPath = join(dir, 'lock');
  const token = `${pid}-${randomBytes(8).toString('hex')}`;
  const start = now();
  const ticketName = `${String(start).padStart(15, '0')}-${String(pid).padStart(10, '0')}-${token.split('-')[1]}.json`;
  const ticket = join(queue, ticketName);
  writeFileSync(ticket, `${JSON.stringify({ pid, cwd, label, since: new Date(start).toISOString(), deadline: start + maxWaitMs })}\n`, { flag: 'wx' });

  let held = false;
  const release = () => {
    unlinkQuiet(ticket);
    if (!held) return;
    held = false;
    const h = readJson(lockPath);
    if (h && h.token === token) unlinkQuiet(lockPath);
  };
  let detach = () => {};
  if (onExit) detach = releaseOnExit(release);
  const done = (r) => {
    if (!r.ok) {
      release();
      detach();
    }
    return r;
  };

  /** How many live tickets are ahead of this run's (0: its turn); dead waiters' tickets are removed on the way. */
  const aheadInQueue = () => {
    let names;
    try {
      names = readdirSync(queue).filter((n) => n.endsWith('.json')).sort();
    } catch {
      return 0;
    }
    let ahead = 0;
    for (const n of names) {
      if (n === ticketName) break;
      const t = readJson(join(queue, n));
      // A ticket whose process is gone, or past its own deadline (a waiter that was killed, its pid reused), is not
      // in the queue any more.
      if (!t || t.unreadable || !isAlive(t.pid) || now() > t.deadline + pollMs * 5) {
        if (t) unlinkQuiet(join(queue, n));
        continue;
      }
      ahead++;
    }
    return ahead;
  };

  /** Removes a dead or stale holder's lock, if it is still the one read; true when this call removed it. */
  const takeOver = (seen) => {
    const mutex = join(dir, 'takeover');
    try {
      if (now() - statSync(mutex).mtimeMs > TAKEOVER_STALE_MS) unlinkQuiet(mutex);
    } catch {
      // none
    }
    if (!createExclusive(mutex, { pid, since: new Date(now()).toISOString() })) return false;
    try {
      const again = readJson(lockPath);
      const same = again && (seen.unreadable ? again.unreadable : again.token === seen.token);
      return same ? unlinkQuiet(lockPath) : false;
    } finally {
      unlinkQuiet(mutex);
    }
  };

  let announced = false;
  let lastNotice = start;
  for (;;) {
    const h = readJson(lockPath);
    if (h) {
      const why = staleReason(h, { now: now(), staleMs, isAlive });
      // Another waiter may be taking it over at this moment: then this one waits a round.
      if (why && takeOver(h)) {
        log(`verify: took over the verify lock from ${describeHolder(h, now())}: ${why}.`);
        continue;
      }
    }
    const ahead = aheadInQueue();
    if (!h && ahead === 0) {
      const record = { pid, cwd, label, since: new Date(now()).toISOString(), token };
      if (createExclusive(lockPath, record)) {
        held = true;
        unlinkQuiet(ticket);
        const waitedMs = now() - start;
        if (announced) log(`verify: got the verify lock after ${fmtWait(waitedMs)}; running.`);
        return { ok: true, release: () => (release(), detach()), waitedMs };
      }
      continue;
    }
    const waited = now() - start;
    const queueNote = ahead > 0 ? `; ${ahead} run${ahead === 1 ? '' : 's'} ahead of this one in the queue` : '';
    const holder = h ? `held by ${describeHolder(h, now())}` : 'free, and an earlier run in the queue takes it next';
    if (waited >= maxWaitMs) {
      return done({
        ok: false,
        waitedMs: waited,
        message: [
          `verify: gave up waiting for the verify lock after ${fmtWait(waited)} (${WAIT_ENV}, ${fmtMin(maxWaitMs)}): ${holder}${queueNote}. Nothing was run.`,
          'Run again later. A lock that is stuck: docs/operations.md "CI and git", the verify lock.',
        ].join('\n'),
      });
    }
    if (!announced) {
      announced = true;
      lastNotice = now();
      log(
        `verify: waiting for the verify lock (one verify at a time on this machine): ${holder}${queueNote}. ` +
          `Waiting up to ${fmtMin(maxWaitMs)} (${WAIT_ENV}); ${SKIP_ENV}=1 runs without it.`,
      );
    } else if (now() - lastNotice >= noticeMs) {
      lastNotice = now();
      log(`verify: still waiting for the verify lock (${fmtWait(waited)}): ${holder}${queueNote}.`);
    }
    await sleep(pollMs);
  }
}

/**
 * Calls `release` when the process exits (normally, on a failure, through process.exit) and on SIGINT, SIGTERM and
 * SIGHUP. On a signal with no other handler (while waiting, or before verify's run installs its own), the signal is
 * raised again after the release, so the process ends as it would have without the lock; when verify's run has its
 * own handler (it stops the steps, then exits), that handler ends the process and the exit hook releases.
 *
 * @returns {() => void} removes the hooks
 */
export function releaseOnExit(release, proc = process) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = new Map();
  const onExitHook = () => release();
  proc.on('exit', onExitHook);
  for (const sig of signals) {
    const h = () => {
      if (proc.listenerCount(sig) > 1) return;
      release();
      detach();
      proc.kill(proc.pid, sig);
    };
    handlers.set(sig, h);
    proc.on(sig, h);
  }
  function detach() {
    proc.off('exit', onExitHook);
    for (const [sig, h] of handlers) proc.off(sig, h);
  }
  return detach;
}
