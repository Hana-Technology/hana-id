#!/usr/bin/env node
// The part of `pnpm verify:mini` (scripts/verify-mini.mjs) that runs on the Mac mini. The laptop sends this file with
// every run, into a folder of that run's own (`~/hana-release-check/<run id>/`), so the Mini needs nothing set up for
// it and a run is never read by another version of it. No dependencies beyond Node's standard library.
//
//   repo                                   makes the check's own clone (REPO_DIR) if it isn't there
//   start <commit> <tree> <wait minutes> <the laptop's cargo folder, in hex>
//                                          checks the tools, then starts `run` as a process of its own: the run goes on
//                                          when the connection that started it is gone
//   run …                                  waits for the machine's lock, checks out the commit in the clone, installs,
//                                          runs `verify --full`, and writes how it ended to state.json
//   status | follow <byte offset> | result | files | file <n> | stop | clean      what the laptop asks
//
// The machine's lock is `~/heavy.lock`, taken with lockf(1) as every other job on the Mini takes it: a running job is
// never stopped. While this waits it renews `~/release.waiting` every few seconds; the other jobs hold back while that
// file is fresh (at most two minutes old), so a release check is the next to run.
//
// state.json is the only account of a run, replaced in one step (a rename), so a reader sees a whole one or the one
// before. Its `outcome` is `passed` only when verify exited 0, nothing asked the run to stop, and verify itself wrote
// its full-pass record during this run. The laptop checks all of it again and writes its own record.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RESULT_KIND = 'hana release check';
export const RESULT_VERSION = 1;
/** Under the home folder: the check's own folder and the clone in it, the lock and the marker, and the Sodax SDK's
 * installed copy. */
export const CHECK_DIR = join('src', 'hana-id-release-check');
export const REPO_DIR = join(CHECK_DIR, 'repo');
export const LOCK_FILE = 'heavy.lock';
export const WAITING_FILE = 'release.waiting';
export const SODAX_DIR = join('src', 'hana-id-sample-partner');
/** A run that takes longer is stopped. */
export const RUN_LIMIT_MS = 90 * 60_000;
/** Runs nobody collected are removed after this. */
export const KEEP_RUNS_MS = 7 * 24 * 60 * 60_000;
/** A run whose process is gone and whose last sign of life is older than this is dead; past DEAD_ANYWAY_MS it is dead
 * whatever its pid says (after a restart another process can have that pid). */
export const DEAD_MS = 60_000;
export const DEAD_ANYWAY_MS = 10 * 60_000;
const BEAT_MS = 5_000;
const POLL_MS = 250;

export const EXIT = Object.freeze({ ok: 0, failed: 1, usage: 2, dead: 3, unknown: 4, missingTools: 6 });

/** What a full check needs on the machine. Without one, verify fails or skips a step minutes into the run, so the run
 * is not started. pnpm is only looked up: asked for its version outside a repository, corepack downloads its newest. */
export const TOOLS = Object.freeze([
  { name: 'pnpm' },
  { name: 'lockf' },
  { name: 'git', args: ['--version'] },
  { name: 'gitleaks', args: ['version'] },
  { name: 'cargo', args: ['--version'] },
  { name: 'cargo-near', cmd: 'cargo', args: ['near', '--version'] },
  { name: 'cargo-audit', cmd: 'cargo', args: ['audit', '--version'] },
  { name: 'forge', args: ['--version'] },
  { name: 'anvil', args: ['--version'] },
  { name: 'cast', args: ['--version'] },
]);

/** The names of TOOLS that aren't here. */
export function missingTools({ env = process.env } = {}) {
  const onPath = (name) => (env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, name)));
  const answers = (cmd, args) => spawnSync(cmd, args, { env, stdio: 'ignore', timeout: 60_000 }).status === 0;
  return TOOLS.filter((t) => !(t.args ? answers(t.cmd ?? t.name, t.args) : onPath(t.name))).map((t) => t.name);
}

/**
 * The environment verify runs in: a few named settings of this machine and nothing else, so what a login shell happens
 * to export can't change what is checked. The Sodax SDK is required: the tests that rebuild its transactions otherwise
 * skip without a word where it isn't installed.
 */
export function verifyEnv(home, env = process.env) {
  const keep = ['PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'CARGO_HOME', 'RUSTUP_HOME'];
  return {
    ...Object.fromEntries(keep.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])),
    HOME: home,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    SODAX_SDK_DIR: join(home, SODAX_DIR),
    REQUIRE_SODAX_SDK: '1',
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const fmt = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`);

/** The run's state, or null before it has one. */
export function readState(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Replaces the run's state in one step. */
export function writeState(dir, state) {
  const tmp = join(dir, `state.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, join(dir, 'state.json'));
}

/** How long since the run's last sign of life. */
function quietFor(dir, state, now = Date.now()) {
  try {
    return now - statSync(join(dir, 'alive')).mtimeMs;
  } catch {
    return now - (Date.parse(state?.queuedAt ?? '') || 0);
  }
}

/** Whether a run that isn't done can still finish. */
export function runAlive(dir, state, now = Date.now()) {
  const quiet = quietFor(dir, state, now);
  if (quiet < DEAD_MS) return true;
  if (quiet > DEAD_ANYWAY_MS) return false;
  try {
    process.kill(state.pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

function touch(path) {
  try {
    const now = new Date();
    utimesSync(path, now, now);
  } catch {
    writeFileSync(path, '');
  }
}

/** Steps that passed without doing their work. verify reports the reviewed NEAR rebuild as passed when it skipped it
 * (another cargo-near or Rust): only its log says so. The laptop refuses a pass with any. */
export function quietSkips(logDir) {
  try {
    return readFileSync(join(logDir, 'reviewed-near.log'), 'utf8').split('\n').filter((l) => l.startsWith('SKIP ')).map((l) => l.slice(0, 300));
  } catch {
    return ['the reviewed NEAR rebuild left no log, so whether it ran is not known'];
  }
}

/** verify's folder of step logs, from the `Logs: <dir>` line it ends with; null when it never got there. */
export function logDirOf(text) {
  const found = [...text.matchAll(/^Logs: (\/.*\/hana-verify-[A-Za-z0-9]+)$/gmu)].at(-1)?.[1] ?? null;
  return found && existsSync(found) ? found : null;
}

/** The regular files under a folder (links are left out), as paths relative to it. */
export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isDirectory()) walk(path);
      else if (st.isFile()) out.push({ name: relative(root, path), size: st.size });
    }
  };
  walk(root);
  return out;
}

/**
 * Makes the clone's contract builds write `to` (the laptop's cargo folder) where this machine's cargo folder stands. A
 * contract's bytes hold the path of every crate that can panic, `/Users/<name>/.cargo/registry/…`, so the same source
 * built under another user name has another code hash, and the reviewed NEAR rebuild compares code hashes with the
 * deployed ones, which were built on the laptop. The hash must still match: this can't make other code pass.
 *
 * The settings are files beside the clone, not in it: cargo reads `.cargo/config.toml` of every folder above the crate,
 * so they reach this clone's builds only, and the checkout stays as the commit has it. A wrapper, not `rustflags`:
 * cargo-near sets RUSTFLAGS itself, and cargo then reads no other. Cargo doesn't rebuild for another wrapper, so
 * `sameBuilds` says whether the clone's Rust build folders were made with this one, at this place.
 *
 * @returns {{ sameBuilds: boolean, cleaned: () => void }} cleaned: to call once other build folders are gone
 */
export function useCargoFolder(home, to, env = process.env) {
  const from = env.CARGO_HOME || join(home, '.cargo');
  for (const p of [from, to]) if (!/^\/[A-Za-z0-9/._-]+$/u.test(p)) throw new Error('a cargo folder with other characters than letters, digits, / . _ and -');
  const dir = join(home, CHECK_DIR);
  mkdirSync(join(dir, '.cargo'), { recursive: true, mode: 0o700 });
  const wrapper = join(dir, 'rustc-wrapper');
  const text = `#!/bin/sh\ncase " $* " in *wasm32-unknown-unknown*) exec "$@" '--remap-path-prefix=${from}=${to}' ;; esac\nexec "$@"\n`;
  writeFileSync(wrapper, text);
  chmodSync(wrapper, 0o700);
  writeFileSync(join(dir, '.cargo', 'config.toml'), `[build]\nrustc-wrapper = ${JSON.stringify(wrapper)}\n`);
  const made = join(dir, 'built-with');
  const now = `${join(home, REPO_DIR)}\n${text}`;
  return { sameBuilds: existsSync(made) && readFileSync(made, 'utf8') === now, cleaned: () => writeFileSync(made, now) };
}

/** The browser folders that `playwright install --dry-run` names and that aren't here. */
export const missingBrowsers = (dryRun) =>
  [...new Set([...dryRun.matchAll(/^\s*Install location:\s+(\/.+?)\s*$/gmu)].map((m) => m[1]))].filter((p) => !existsSync(p));

/** Starts and closes each browser with the checked commit's Playwright, and names those that don't start. Run in the e2e
 * package. macOS's WebKit needs someone logged in on the machine's own screen: after a restart it hangs at its start,
 * and each of its tests would wait three minutes for it. */
export const START_BROWSERS = `
const playwright = require('@playwright/test');
(async () => {
  for (const name of ['chromium', 'firefox', 'webkit']) {
    try {
      await (await playwright[name].launch({ timeout: 60000 })).close();
    } catch (e) {
      console.log('DOES NOT START ' + name + ': ' + String(e && e.message).split('\\n')[0]);
      process.exitCode = 1;
    }
  }
})();
`;

/**
 * The machine's lock, held by a child of lockf that ends when this process does, however it ends. A few seconds a try:
 * the marker is renewed between two. `release` resolves once the lock is free.
 *
 * @returns {Promise<{ release: () => Promise<void> } | { stopped: true } | { gaveUp: string }>}
 */
export async function takeLock({ home, dir, waitMs, lockTry = 5, say, signal, queued = Date.now(), env = process.env }) {
  const marker = join(home, WAITING_FILE);
  let said = 0;
  for (;;) {
    if (signal?.aborted) {
      // Nobody is to hold back for a run that is over.
      rmSync(marker, { force: true });
      return { stopped: true };
    }
    touch(marker);
    const child = spawn('lockf', ['-k', '-s', '-t', String(lockTry), join(home, LOCK_FILE), '/bin/sh', '-c', 'echo held; exec cat >/dev/null'], { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    const gone = new Promise((res) => {
      child.once('error', () => res());
      child.once('close', () => res());
    });
    const release = () => {
      child.stdin.end();
      return gone;
    };
    const got = await new Promise((res) => {
      child.stdout.once('data', () => res('held'));
      child.once('error', (e) => res(`lockf did not start: ${e.message}`));
      child.once('close', (code) => res(code));
    });
    if (got === 'held') {
      // Another release check that waits puts the marker back within seconds.
      rmSync(marker, { force: true });
      if (signal?.aborted) {
        await release();
        return { stopped: true };
      }
      say(`the Mac mini is free (waited ${fmt(Date.now() - queued)})`);
      return { release };
    }
    if (got !== 75) throw new Error(typeof got === 'string' ? got : `lockf failed (exit ${got})`);
    const waited = Date.now() - queued;
    if (waited >= waitMs) {
      rmSync(marker, { force: true });
      return { gaveUp: `the Mac mini was busy for ${fmt(waited)}` };
    }
    if (Date.now() - said >= 60_000) {
      say(said === 0 ? `the Mac mini is busy with another check, which is left to finish; this one is next (it waits up to ${fmt(waitMs)})` : `still waiting for the Mac mini (${fmt(waited)})`);
      said = Date.now();
    }
    await sleep(200);
  }
}

/**
 * The run itself. `signal` asks it to stop. Returns the final state, which it has written.
 *
 * @param {{ dir: string, home: string, commit: string, tree: string, waitMs: number, cargoFolder: string,
 *   signal?: AbortSignal, env?: NodeJS.ProcessEnv, lockTry?: number, limitMs?: number }} o cargoFolder: the laptop's
 */
export async function runCheck({ dir, home, commit, tree, waitMs, cargoFolder, signal, env = process.env, lockTry, limitMs = RUN_LIMIT_MS }) {
  const repo = join(home, REPO_DIR);
  const logPath = join(dir, 'run.log');
  const log = openSync(logPath, 'a');
  const say = (line) => writeFileSync(log, `release check: ${line}\n`);
  const queued = Date.now();
  let state = {
    kind: RESULT_KIND, version: RESULT_VERSION, runId: basename(dir), commit, tree, pid: process.pid, phase: 'waiting', outcome: null, exitCode: null, message: null,
    queuedAt: iso(queued), gotLockAt: null, verifyStartedAt: null, verifyEndedAt: null, endedAt: null, quietSkips: [], record: null,
  };
  const save = (change) => writeState(dir, (state = { ...state, ...change }));
  touch(join(dir, 'alive'));
  save({});
  const beat = setInterval(() => touch(join(dir, 'alive')), BEAT_MS);

  const settings = verifyEnv(home, env);
  let current = null;
  let timedOut = false;
  const endCurrent = () => current?.kill('SIGTERM');
  signal?.addEventListener('abort', endCurrent);
  const stopped = () => Boolean(signal?.aborted) || timedOut;
  /** Runs a command to its end, its output to `out`. */
  const exec = (cmd, args, out) =>
    new Promise((res) => {
      if (stopped()) return res(130);
      current = spawn(cmd, args, { cwd: repo, env: settings, stdio: ['ignore', out, out] });
      current.once('error', () => res(127));
      current.once('close', (code) => res(code ?? 128));
    }).finally(() => {
      current = null;
    });
  /** As exec, its output to a file of its own, and returned. */
  const read = async (name, cmd, args) => {
    const path = join(dir, name);
    const fd = openSync(path, 'w');
    const code = await exec(cmd, args, fd);
    closeSync(fd);
    return { code, text: readFileSync(path, 'utf8') };
  };
  const git = async (...args) => {
    const r = await read('git.out', 'git', args);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.text.trim().slice(0, 400)}`);
    return r.text.trim();
  };
  const ended = (outcome, message, more = {}) => ({ outcome, message, ...more });

  let lock = null;
  const body = async () => {
    lock = await takeLock({ home, dir, waitMs, lockTry, say, signal, queued, env });
    if (lock.stopped) return ended('stopped', 'stopped while it waited');
    if (lock.gaveUp) return ended('busy', lock.gaveUp);
    save({ phase: 'preparing', gotLockAt: iso() });
    const cargo = useCargoFolder(home, cargoFolder, env);

    // The clone is this check's own. Everything but the installed packages and Rust's build folders goes, ignored files
    // too: what an earlier commit left can't take part in this one's check.
    await git('checkout', '--quiet', '--detach', '--force', commit);
    await git('clean', '-ffdxq', '-e', 'node_modules', ...(cargo.sameBuilds ? ['-e', 'target'] : []));
    cargo.cleaned();
    const records = join(repo, '.git', 'hana-verify');
    // An earlier pass must not be there to be taken for this run's.
    for (const f of existsSync(records) ? readdirSync(records) : []) if (f.startsWith('full-')) rmSync(join(records, f), { force: true });
    if ((await git('rev-parse', 'HEAD')) !== commit || (await git('rev-parse', 'HEAD^{tree}')) !== tree) return ended('error', 'the checkout is not the commit and tree that were sent');
    const install = await read('install.log', 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline']);
    if (stopped()) return ended('stopped', 'stopped before the check started');
    if (install.code !== 0) return ended('failed', `pnpm install failed (exit ${install.code}):\n${install.text.split('\n').slice(-20).join('\n')}`);
    const browsers = await read('browsers.log', 'pnpm', ['--filter', '@hana-id/e2e', 'exec', 'playwright', 'install', '--dry-run', 'chromium', 'firefox', 'webkit']);
    const absent = missingBrowsers(browsers.text);
    if (absent.length) return ended('error', `the browsers this commit's Playwright uses are not installed there: ${absent.map((p) => basename(p)).join(', ')}`);
    if (stopped()) return ended('stopped', 'stopped before the check started');
    const starts = await read('browser-starts.log', 'pnpm', ['--filter', '@hana-id/e2e', 'exec', 'node', '-e', START_BROWSERS]);
    if (stopped()) return ended('stopped', 'stopped before the check started');
    if (starts.code !== 0) {
      const dead = starts.text.split('\n').filter((l) => l.startsWith('DOES NOT START ')).map((l) => l.slice('DOES NOT START '.length, 300));
      const hint = dead.some((l) => l.startsWith('webkit')) ? '. WebKit needs someone logged in on the Mac mini\'s own screen, which a restart ends' : '';
      return ended('error', `a browser does not start there: ${dead.join('; ') || starts.text.trim().slice(-400)}${hint}`);
    }

    const started = Date.now();
    save({ phase: 'running', verifyStartedAt: iso(started) });
    const from = statSync(logPath).size;
    const timer = setTimeout(() => {
      timedOut = true;
      endCurrent();
    }, limitMs);
    // node itself, not `pnpm verify`: a stop reaches verify at once, and verify ends its own steps.
    const exitCode = await exec(process.execPath, ['scripts/verify.mjs', '--full'], log);
    clearTimeout(timer);
    const logDir = logDirOf(readFileSync(logPath).subarray(from).toString('utf8'));
    const done = { exitCode, verifyEndedAt: iso(), logDir };
    // verify's own record leaves the clone whatever happened: state.json is the only account of a pass, and a record
    // left here would outlive a later failure.
    const recordPath = join(records, `full-${tree}.json`);
    let record = null;
    try {
      record = JSON.parse(readFileSync(recordPath, 'utf8'));
    } catch {
      // none, or not a whole one
    }
    rmSync(recordPath, { force: true });
    if (stopped()) return ended('stopped', timedOut ? `stopped: it ran longer than ${fmt(limitMs)}` : 'stopped', done);
    if (exitCode !== 0) return ended('failed', 'the full check failed', done);
    if (!record) return ended('failed', 'verify exited 0 but recorded no full pass (its last line says why)', done);
    if (!(Date.parse(record.finishedAt) >= started)) return ended('error', "the full-pass record is not this run's", done);
    return ended('passed', null, { ...done, record, quietSkips: logDir ? quietSkips(logDir) : ["verify's step logs are gone, so whether the reviewed NEAR rebuild ran is not known"] });
  };

  let end;
  try {
    end = await body();
  } catch (e) {
    end = stopped() ? ended('stopped', 'stopped') : ended('error', e.message);
  }
  // Before the run is seen as over: whoever starts the next one then finds the machine free.
  await lock?.release?.();
  // A stop that came as it ended still leaves no pass.
  if (end.outcome === 'passed' && stopped()) end = ended('stopped', 'stopped as it ended', { exitCode: end.exitCode });
  let files = [];
  if (end.logDir && end.outcome !== 'passed') {
    try {
      files = listFiles(end.logDir);
    } catch {
      // gone: no evidence to offer
    }
  }
  writeFileSync(join(dir, 'files.json'), JSON.stringify({ dir: end.logDir ?? null, files }));
  if (end.outcome !== 'passed') say(`${end.outcome}: ${end.message}`);
  closeSync(log);
  save({ ...end, phase: 'done', endedAt: iso() });
  clearInterval(beat);
  signal?.removeEventListener('abort', endCurrent);
  return state;
}

/** Writes the run's log from a byte offset on, until the run is done (EXIT.ok) or can't finish (EXIT.dead). */
export async function follow(dir, offset, { write = (b) => new Promise((r) => process.stdout.write(b, r)), poll = POLL_MS } = {}) {
  const buf = Buffer.alloc(256 * 1024);
  let at = offset;
  const drain = async () => {
    let fd;
    try {
      fd = openSync(join(dir, 'run.log'), 'r');
    } catch {
      return;
    }
    try {
      for (let n; (n = readSync(fd, buf, 0, buf.length, at)) > 0; at += n) await write(Buffer.from(buf.subarray(0, n)));
    } finally {
      closeSync(fd);
    }
  };
  for (;;) {
    // The state first, then the log: a run seen as done has written its last line.
    const state = readState(dir);
    if (!state) return EXIT.unknown;
    const over = state.phase === 'done' ? EXIT.ok : runAlive(dir, state) ? null : EXIT.dead;
    await drain();
    if (over !== null) return over;
    await sleep(poll);
  }
}

/** Makes the clone's folder: empty, the laptop pushes the commit into it. */
export function ensureRepo(home) {
  const repo = join(home, REPO_DIR);
  if (existsSync(join(repo, '.git'))) return;
  mkdirSync(repo, { recursive: true, mode: 0o700 });
  const r = spawnSync('git', ['init', '--quiet', repo], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git init failed: ${r.stderr}`);
}

/** Removes the folders of runs nobody collected. */
export function pruneRuns(runs, now = Date.now()) {
  for (const name of readdirSync(runs)) {
    const path = join(runs, name);
    if (now - statSync(path).mtimeMs > KEEP_RUNS_MS) rmSync(path, { recursive: true, force: true });
  }
}

async function main() {
  const self = fileURLToPath(import.meta.url);
  const dir = dirname(self);
  const home = process.env.HOME;
  const [cmd, ...args] = process.argv.slice(2);
  const number = (v) => (/^\d{1,12}$/u.test(v ?? '') ? Number(v) : null);
  if (cmd === 'repo') {
    pruneRuns(dirname(dir));
    ensureRepo(home);
    return EXIT.ok;
  }
  if (cmd === 'start' || cmd === 'run') {
    const [commit, tree, wait, cargo] = args;
    if (![commit, tree].every((h) => /^[0-9a-f]{40}$/u.test(h ?? '')) || number(wait) === null || !/^(?:[0-9a-f]{2})+$/u.test(cargo ?? '')) return EXIT.usage;
    if (cmd === 'run') {
      const stop = new AbortController();
      for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => stop.abort());
      const state = await runCheck({ dir, home, commit, tree, waitMs: number(wait) * 60_000, cargoFolder: Buffer.from(cargo, 'hex').toString('utf8'), signal: stop.signal });
      return state.outcome === 'passed' ? EXIT.ok : EXIT.failed;
    }
    // Asked again after a dropped connection: the run is there already.
    if (readState(dir)) return EXIT.ok;
    const missing = missingTools();
    if (missing.length) {
      console.log(missing.join(', '));
      return EXIT.missingTools;
    }
    const out = openSync(join(dir, 'runner.out'), 'a');
    // detached: a session of its own, so the end of the ssh session doesn't end it.
    spawn(process.execPath, [self, 'run', commit, tree, wait, cargo], { cwd: dir, detached: true, stdio: ['ignore', out, out] }).unref();
    for (let i = 0; i < 100; i++) {
      if (readState(dir)) return EXIT.ok;
      await sleep(100);
    }
    console.log(readFileSync(join(dir, 'runner.out'), 'utf8').slice(-2000));
    return EXIT.failed;
  }
  const state = readState(dir);
  if (!state) return EXIT.unknown;
  if (cmd === 'status') return EXIT.ok;
  if (cmd === 'follow') return number(args[0]) === null ? EXIT.usage : follow(dir, number(args[0]));
  if (cmd === 'result') {
    if (state.phase !== 'done') return EXIT.dead;
    await new Promise((r) => process.stdout.write(JSON.stringify(state), r));
    return EXIT.ok;
  }
  if (cmd === 'files' || cmd === 'file') {
    let kept;
    try {
      kept = JSON.parse(readFileSync(join(dir, 'files.json'), 'utf8'));
    } catch {
      kept = { dir: null, files: [] };
    }
    if (cmd === 'files') {
      await new Promise((r) => process.stdout.write(JSON.stringify(kept.files), r));
      return EXIT.ok;
    }
    const f = number(args[0]) === null ? undefined : kept.files[number(args[0])];
    if (!f) return EXIT.usage;
    await new Promise((r) => process.stdout.write(readFileSync(join(kept.dir, f.name)), r));
    return EXIT.ok;
  }
  if (cmd === 'stop') {
    // A recent sign of life says the pid is still this run's, not another process's.
    if (state.phase !== 'done' && quietFor(dir, state) < DEAD_MS) process.kill(state.pid, 'SIGTERM');
    for (let i = 0; i < 180; i++) {
      const now = readState(dir);
      // Gone: the command that watches it has collected it.
      if (!now) return EXIT.unknown;
      if (now.phase === 'done') return EXIT.ok;
      if (!runAlive(dir, now)) return EXIT.dead;
      await sleep(250);
    }
    return EXIT.failed;
  }
  if (cmd === 'clean') {
    if (state.phase !== 'done' && runAlive(dir, state)) return EXIT.failed;
    spawnSync('git', ['-C', join(home, REPO_DIR), 'update-ref', '-d', `refs/release-check/${basename(dir)}`], { stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
    return EXIT.ok;
  }
  return EXIT.usage;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exit(await main());
