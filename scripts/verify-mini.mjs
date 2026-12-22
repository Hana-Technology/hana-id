#!/usr/bin/env node
// `pnpm verify:mini`: the full check before a deploy (`pnpm verify --full`), run on the Mac mini instead of this
// laptop (docs/operations.md "The full check on the Mac mini"). Only a full pass comes back, as the record
// `pnpm deploy:env` asks for (scripts/verify-stamp.mjs); the deploy itself, and every secret, stay here.
//
//   pnpm verify:mini [<commit>]     check that commit (default: HEAD). Run again after a dropped connection or Ctrl-C,
//                                   it picks the same run up where it is
//     --wait <minutes>              how long to wait for the Mini while it is busy (default 60)
//     --stop                        stop that commit's run on the Mini; nothing is recorded
//
// The Mini's ssh destination is never in this repository (it is public): HANA_MINI_SSH, or the one line of
// `~/.config/hana-id/mini-ssh`.
//
// Exit codes: 0 a full pass, recorded; 1 the check failed or could not run; 2 wrong use; 3 the run ended but its pass is
// not accepted, or it died; 5 the Mini can't be reached; 75 it was busy the whole wait; 130 Ctrl-C. Nothing but 0
// leaves a record.
//
// What crosses: to the Mini, the commit (git push) and scripts/release-check-runner.mjs; from it, the run's log (shown
// here without control characters), a JSON account of the run, and after a failure its log files. All of it is data:
// nothing from the Mini is run here, no file name or path of its is used as given, and its record is not copied but
// checked (acceptResult) and written again from the fields that passed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { EXIT, REPO_DIR, RESULT_KIND, RESULT_VERSION } from './release-check-runner.mjs';
import { STAMP_FOLDER, failureLines, readParts, stampProblem, writeStamp } from './verify-stamp.mjs';

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'release-check-runner.mjs');
export const HOST_ENV = 'HANA_MINI_SSH';
export const HOST_FILE = join('.config', 'hana-id', 'mini-ssh');
export const DEFAULT_WAIT_MIN = 60;
/** How far the two machines' clocks may differ. */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** How long a sent run can be picked up. */
export const PICK_UP_MS = 24 * 60 * 60_000;
/** ssh's own exit code when the connection, not the command, failed. */
const SSH_FAILED = 255;
const LAPTOP_RUN = 'To run it on this laptop instead: corepack pnpm verify --full';

const HASH = /^[0-9a-f]{40}$/u;
const RUN_ID = /^[0-9a-f]{12}-[0-9a-f]{16}$/u;

/** Text from the Mini as it may be shown or kept: without control characters (a terminal acts on them). */
export const plain = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, '');

/** As plain, and one line: what goes into the record is printed later beside deploy:env's own lines. */
const oneLine = (text) => plain(text).replace(/\s+/gu, ' ').trim();

export function parseArgs(argv) {
  const o = { commit: 'HEAD', wait: DEFAULT_WAIT_MIN, stop: false, help: false };
  let given = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--stop') o.stop = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--wait') {
      const v = argv[++i];
      if (!/^\d{1,3}$/u.test(v ?? '')) throw new Error('--wait needs a number of minutes (0 to 999)');
      o.wait = Number(v);
    } else if (a === '--resume') throw new Error('--resume is not for the Mini: a check there always runs every step');
    else if (a.startsWith('-')) throw new Error(`unknown option ${a} (see --help)`);
    else if (given) throw new Error('one commit at a time');
    else [o.commit, given] = [a, true];
  }
  return o;
}

/**
 * The Mini's ssh destination: a name from ~/.ssh/config, or user@host. Nothing else is taken: a value starting with
 * `-` would be read as an ssh option, and options can run commands on this laptop.
 */
export function miniHost({ env = process.env, home = homedir(), read = (p) => readFileSync(p, 'utf8') } = {}) {
  let v = (env[HOST_ENV] ?? '').trim();
  let from = HOST_ENV;
  if (!v) {
    from = `~/${HOST_FILE}`;
    try {
      v = read(join(home, HOST_FILE)).trim();
    } catch {
      throw new Error(`where the Mac mini is isn't set: put its ssh name (as in \`ssh <name>\`) in ${from}, or in ${HOST_ENV}`);
    }
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._-]*)?$/u.test(v)) throw new Error(`${from} must be one ssh name, or user@host`);
  return v;
}

/** No password or host-key question, no agent, port or display handed over, and no command of ssh's own here. */
export const SSH_OPTIONS = Object.freeze([
  'BatchMode=yes', 'StrictHostKeyChecking=yes', 'ConnectTimeout=10', 'ServerAliveInterval=15', 'ServerAliveCountMax=4',
  'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RequestTTY=no',
].flatMap((o) => ['-o', o]));

/** What ssh and the push are given of this shell's environment: ssh can be set up to send variables on (SendEnv), so
 * none that could be a secret is there to send. */
export function sshEnv(env = process.env) {
  return Object.fromEntries(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'SSH_AUTH_SOCK'].filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}

/** The command line for the Mini's shell: every part is a run id, a word or a number this file made. */
export function remoteCommand(runId, args) {
  if (!RUN_ID.test(runId) || !args.every((a) => /^[a-z0-9]+$/u.test(a))) throw new Error('not a runner command');
  // A login shell: node and the tools are on its PATH only.
  return `exec "$SHELL" -lc 'f="$HOME/hana-release-check/${runId}/runner.mjs"; [ -f "$f" ] || exit ${EXIT.unknown}; exec node "$f" ${args.join(' ')}'`;
}

/** Puts the runner in the run's folder: only a whole one (its hash is checked there) is given its name. */
export function sendCommand(runId, sha256) {
  if (!RUN_ID.test(runId) || !/^[0-9a-f]{64}$/u.test(sha256)) throw new Error('not a runner command');
  const d = `"$HOME/hana-release-check/${runId}"`;
  return `umask 077; mkdir -p ${d} && cd ${d} && cat > runner.tmp && [ "$(shasum -a 256 < runner.tmp | cut -c1-64)" = ${sha256} ] && mv runner.tmp runner.mjs`;
}

/**
 * Runs a command on the Mini.
 *
 * @returns {Promise<{ code: number, out: Buffer, err: string, tooBig: boolean }>}
 */
export function overSsh(host, command, { ssh = 'ssh', env = process.env, input = null, onData = null, maxBytes = 1024 * 1024 } = {}) {
  return new Promise((res) => {
    const child = spawn(ssh, [...SSH_OPTIONS, host, command], { env: sshEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    let size = 0;
    let err = '';
    let tooBig = false;
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    child.stdout.on('data', (b) => {
      if (onData) return onData(b);
      size += b.length;
      if (size > maxBytes) {
        tooBig = true;
        child.kill();
      } else out.push(b);
    });
    child.stderr.on('data', (b) => {
      err = (err + b.toString('utf8')).slice(-2000);
    });
    child.once('error', (e) => res({ code: SSH_FAILED, out: Buffer.alloc(0), err: e.message, tooBig }));
    child.once('close', (code) => res({ code: code ?? SSH_FAILED, out: Buffer.concat(out), err: plain(err).trim(), tooBig }));
  });
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A time as verify writes it, or NaN. */
const time = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(v) ? Date.parse(v) : NaN);
const lines = (v) => Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && x.length <= 1000);
const RECORD_KEYS = ['kind', 'commit', 'tree', 'finishedAt', 'ms', 'skipped', 'runs', 'oldestPassAt', 'flaky', 'earlierFailures'];

/**
 * What the Mini says about a run, checked against what was sent. The record it gives is taken only when all of this
 * holds; anything else is refused, never repaired:
 *
 * - it is this run's (the random id made here for it), of the commit and the tree sent;
 * - the run ended by itself, verify exited 0, and no step passed by skipping its work;
 * - the record has verify's fields and no other: one this file doesn't know could mean something it should act on;
 * - one run passed every step: none skipped (this laptop can run the ones the Mini couldn't), none carried over;
 * - every step started after the commit was sent and ended before now, as far as the two clocks can say;
 * - deploy:env would take it (stampProblem).
 *
 * @param {unknown} result
 * @param {{ runId: string, commit: string, tree: string, sentAt: number, now: number }} sent
 * @returns {{ record: object } | { refused: string }}
 */
export function acceptResult(result, { runId, commit, tree, sentAt, now }) {
  const no = (refused) => ({ refused });
  if (!isObject(result) || result.kind !== RESULT_KIND || result.version !== RESULT_VERSION) return no('its account of the run is not in the format this command reads');
  if (result.runId !== runId) return no('its account is of another run');
  if (result.commit !== commit || result.tree !== tree) return no('its account is of another commit or tree');
  if (result.phase !== 'done' || result.outcome !== 'passed' || result.exitCode !== 0) return no('the run did not pass');
  if (!lines(result.quietSkips)) return no('its account does not say whether a step skipped its work');
  if (result.quietSkips.length) return no(`a step passed without doing its work: ${oneLine(result.quietSkips[0])}`);
  const r = result.record;
  if (!isObject(r) || r.kind !== 'verify --full') return no('there is no full-pass record in it');
  const unknown = Object.keys(r).filter((k) => !RECORD_KEYS.includes(k));
  if (unknown.length) return no(`the record has a field this command does not know (${oneLine(unknown[0]).slice(0, 40)})`);
  if (r.commit !== commit) return no('the record is for another commit');
  if (r.tree !== tree) return no('the record is for another tree');
  if (!Number.isFinite(r.ms) || r.ms < 0 || !lines(r.flaky) || !lines(r.earlierFailures) || !Array.isArray(r.skipped)) return no('the record is not in the format verify writes');
  if (r.skipped.length) return no(`the check there skipped a step: ${oneLine(r.skipped[0]).slice(0, 300)}`);
  if (r.runs !== 1) return no('the record is put together from more than one run');
  const from = time(r.oldestPassAt);
  const to = time(r.finishedAt);
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) return no('the record has no usable times');
  if (from < sentAt - CLOCK_SKEW_MS) return no('the record is older than the run: a step in it passed before the commit was sent (or the clocks differ by over 5 minutes)');
  if (to > now + CLOCK_SKEW_MS) return no('the record is from the future (or the clocks differ by over 5 minutes)');
  const record = { commit, tree, finishedAt: r.finishedAt, ms: r.ms, skipped: [], runs: 1, oldestPassAt: r.oldestPassAt, flaky: r.flaky.map(oneLine), earlierFailures: r.earlierFailures.map(oneLine) };
  const problem = stampProblem(record, { tree, now });
  return problem ? no(problem) : { record };
}

/** The run sent for a commit and not collected yet, or null. */
export function readPending(path, { commit, tree, now }) {
  try {
    const p = JSON.parse(readFileSync(path, 'utf8'));
    return RUN_ID.test(p.runId) && p.commit === commit && p.tree === tree && Number.isSafeInteger(p.sentAt) && p.sentAt <= now && now - p.sentAt < PICK_UP_MS ? p : null;
  } catch {
    return null;
  }
}

/** Where a file of the Mini's goes under the evidence folder: its name with anything but plain characters replaced, so
 * no name of its can lead out of the folder or hide. */
export function evidencePath(name, index) {
  const parts = String(name).split('/').map((p) => p.replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^\.+/u, '_').slice(0, 120)).filter(Boolean);
  return parts.length && parts.length <= 6 ? join(...parts) : `file-${index}`;
}
const EVIDENCE_FILES = 500;
const EVIDENCE_FILE_BYTES = 64 * 1024 * 1024;
const EVIDENCE_BYTES = 512 * 1024 * 1024;

/**
 * Shows the Mini's output line by line, plain. verify's own closing lines there name a record and a --resume that are
 * the Mini's, so they say so.
 */
export function shower(log) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  const show = (l) => log(plain(/^verify: (?:full pass recorded|.*--resume)/u.test(l) ? `(on the Mac mini) ${l}` : l));
  return {
    data(b) {
      const parts = (rest + decoder.write(b)).split('\n');
      rest = parts.pop();
      parts.forEach(show);
      // A line that never ends is shown in pieces, not kept.
      if (rest.length > 100_000) [rest] = ['', show(rest)];
    },
    end() {
      if (rest) show(rest);
      rest = '';
    },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The command. Returns its exit code (the list at the top).
 *
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, home?: string, log?: (line: string) => void, now?: () => number,
 *   ssh?: string, retryMs?: number, giveUpMs?: number, tmp?: string }} [deps] stand-ins for the tests; retryMs, giveUpMs:
 *   how long between two tries to connect again after a drop, and for how long in all
 */
export async function main(argv, { cwd = process.cwd(), env = process.env, home = homedir(), log = console.log, now = Date.now, ssh = 'ssh', retryMs = 5_000, giveUpMs = 10 * 60_000, tmp = tmpdir() } = {}) {
  let o;
  let host;
  try {
    o = parseArgs(argv);
    if (o.help) {
      const text = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1);
      log(text.slice(0, text.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/u, '')).join('\n'));
      return 0;
    }
    host = miniHost({ env, home });
  } catch (e) {
    log(`verify:mini: ${e.message}`);
    return 2;
  }
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const commit = o.commit.startsWith('-') ? null : git('rev-parse', '--verify', '--quiet', `${o.commit}^{commit}`);
  const tree = commit && git('rev-parse', '--verify', '--quiet', `${commit}^{tree}`);
  const common = git('rev-parse', '--git-common-dir');
  if (!HASH.test(commit ?? '') || !HASH.test(tree ?? '') || !common) {
    log(`verify:mini: ${plain(o.commit)} is not a commit here`);
    return 2;
  }
  const dir = join(isAbsolute(common) ? common : resolve(cwd, common), STAMP_FOLDER);
  const pendingPath = join(dir, `mini-run-${commit}.json`);
  const forget = () => rmSync(pendingPath, { force: true });

  const remote = (command, more = {}) => overSsh(host, command, { ssh, env, ...more });
  const unreachable = (r) => {
    log(`verify:mini: THE MAC MINI CAN'T BE REACHED (${(r.err.split('\n').at(-1) || 'no answer').slice(0, 200)}). Nothing was checked and nothing is recorded.`);
    log(`Check that it is on and on the network, then run this again. ${LAPTOP_RUN}`);
    return 5;
  };
  /** A command that may be asked again: after a dropped connection it is, until giveUpMs without one. */
  const steady = async (makeCommand, more = {}) => {
    let since = null;
    for (;;) {
      const started = now();
      const r = await remote(makeCommand(), more);
      if (r.code !== SSH_FAILED || r.tooBig) return r;
      // A connection that held for a while starts the count again.
      if (since === null || now() - started > 60_000) {
        since = now();
        log('verify:mini: the connection to the Mac mini dropped; the run there goes on. Connecting again…');
      }
      if (now() - since >= giveUpMs) return r;
      await wait(retryMs);
    }
  };
  const lost = () => {
    log('verify:mini: no connection to the Mac mini for a while. The run there may still be going: nothing is recorded here yet, and nothing is lost.');
    log(`Run the same command again to pick it up. ${LAPTOP_RUN}`);
    return 5;
  };

  let run = readPending(pendingPath, { commit, tree, now: now() });

  if (o.stop) {
    if (!run) {
      log(`verify:mini: no run of ${commit.slice(0, 12)} to stop`);
      return 0;
    }
    const r = await remote(remoteCommand(run.runId, ['stop']));
    if (r.code === SSH_FAILED) return unreachable(r);
    if (r.code !== EXIT.ok && r.code !== EXIT.dead && r.code !== EXIT.unknown) {
      log('verify:mini: the run did not stop yet: run --stop again');
      return 1;
    }
    if (r.code === EXIT.unknown) {
      forget();
      log(`verify:mini: the run of ${commit.slice(0, 12)} is over already: the command that watched it says how it ended`);
      return 0;
    }
    // Only a run that is over can answer: one that passed before the stop reached it is not called stopped.
    const ended = r.code === EXIT.ok ? await remote(remoteCommand(run.runId, ['result'])) : null;
    if (ended?.out.toString('utf8').includes('"outcome":"passed"')) {
      log(`verify:mini: the run of ${commit.slice(0, 12)} had passed already, so there was nothing to stop. Without --stop, the same command records it`);
      return 1;
    }
    await remote(remoteCommand(run.runId, ['clean']));
    forget();
    log(`verify:mini: the run of ${commit.slice(0, 12)} is stopped; nothing is recorded`);
    return 0;
  }

  if (run) {
    const r = await remote(remoteCommand(run.runId, ['status']));
    if (r.code === SSH_FAILED) return unreachable(r);
    if (r.code === EXIT.ok) log(`verify:mini: picking up the run of ${commit.slice(0, 12)} sent at ${new Date(run.sentAt).toISOString()}`);
    else run = null;
  }
  if (!run) {
    run = { runId: `${commit.slice(0, 12)}-${randomBytes(8).toString('hex')}`, commit, tree, sentAt: now() };
    log(`verify:mini: sending ${commit.slice(0, 12)} (tree ${tree.slice(0, 12)}) to the Mac mini`);
    const runner = readFileSync(RUNNER);
    const sent = await remote(sendCommand(run.runId, createHash('sha256').update(runner).digest('hex')), { input: runner });
    if (sent.code === SSH_FAILED) return unreachable(sent);
    const repo = sent.code === 0 ? await remote(remoteCommand(run.runId, ['repo'])) : sent;
    if (repo.code === SSH_FAILED) return unreachable(repo);
    if (repo.code !== 0) {
      log(`verify:mini: the Mac mini answers, but the check could not be set up there (exit ${repo.code}): ${repo.err.slice(-400) || plain(repo.out.toString('utf8')).slice(-400)}\nNothing was checked. ${LAPTOP_RUN}`);
      return 1;
    }
    // ssh through the same options; only this commit goes, under a name of the run's own (no branch, no tag).
    const push = spawnSync('git', ['push', '--quiet', '--no-follow-tags', '--recurse-submodules=no', `${host}:${REPO_DIR}`, `${commit}:refs/release-check/${run.runId}`], {
      cwd, encoding: 'utf8', env: { ...sshEnv(env), GIT_SSH_COMMAND: [ssh, ...SSH_OPTIONS].join(' ') },
    });
    if (push.status !== 0) {
      log(`verify:mini: the commit could not be sent: ${plain(push.stderr ?? '').trim().slice(-400)}\nNothing was checked. ${LAPTOP_RUN}`);
      return 1;
    }
    // Before the start: a connection that drops during it leaves a run that can be found again.
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${pendingPath}.tmp`, `${JSON.stringify(run)}\n`);
    renameSync(`${pendingPath}.tmp`, pendingPath);
    // Where this laptop's Rust packages are: the contracts' bytes hold that path (useCargoFolder in the runner).
    const cargo = Buffer.from(env.CARGO_HOME || join(home, '.cargo')).toString('hex');
    const started = await steady(() => remoteCommand(run.runId, ['start', commit, tree, String(o.wait), cargo]));
    if (started.code === SSH_FAILED) return lost();
    if (started.code !== 0) {
      forget();
      const said = plain(started.out.toString('utf8')).trim().slice(-1000);
      log(started.code === EXIT.missingTools ? `verify:mini: the Mac mini lacks what the full check needs: ${said}. Nothing was checked. ${LAPTOP_RUN}` : `verify:mini: the check did not start there: ${said || started.err}\nNothing was checked. ${LAPTOP_RUN}`);
      return 1;
    }
  }
  log('verify:mini: Ctrl-C leaves the run going (the same command picks it up; --stop stops it)\n');

  let at = 0;
  const show = shower(log);
  const followed = await steady(() => remoteCommand(run.runId, ['follow', String(at)]), {
    onData(b) {
      at += b.length;
      show.data(b);
    },
  });
  show.end();
  if (followed.code === SSH_FAILED) return lost();
  const clean = () => remote(remoteCommand(run.runId, ['clean']));
  if (followed.code !== EXIT.ok) {
    forget();
    await clean();
    log(`\nverify:mini: the run on the Mac mini died before it ended (a restart, or it was killed). Nothing is recorded: run this again. ${LAPTOP_RUN}`);
    return 3;
  }

  const answer = await steady(() => remoteCommand(run.runId, ['result']));
  if (answer.code === SSH_FAILED && !answer.tooBig) return lost();
  let result = null;
  try {
    result = answer.code === 0 ? JSON.parse(answer.out.toString('utf8')) : null;
  } catch {
    // not JSON: acceptResult refuses it
  }
  const outcome = isObject(result) ? result.outcome : null;
  if (['failed', 'stopped', 'error', 'busy'].includes(outcome)) {
    const why = plain(result.message ?? '').slice(0, 2000);
    const evidence = outcome === 'busy' ? null : await copyEvidence({ steady, runId: run.runId, tmp, log });
    if (evidence) log(`\nThe logs, traces and screenshots, copied from the Mac mini (a log named above is here under the same file name): ${evidence}`);
    forget();
    await clean();
    if (outcome === 'busy') {
      log(`\nverify:mini: THE MAC MINI STAYED BUSY: nothing was checked and nothing is recorded (${why}). It can be reached: run this again later, or with a longer --wait. ${LAPTOP_RUN}`);
      return 75;
    }
    log(`\nverify:mini: ${outcome === 'failed' ? 'FAILED' : outcome === 'stopped' ? 'STOPPED' : 'COULD NOT RUN'} on the Mac mini: ${why}. Nothing is recorded for deploy:env.`);
    return 1;
  }
  const verdict = acceptResult(result, { runId: run.runId, commit, tree, sentAt: run.sentAt, now: now() });
  if ('refused' in verdict) {
    forget();
    log(`\nverify:mini: THE MAC MINI'S PASS IS NOT ACCEPTED: ${verdict.refused}. Nothing is recorded for deploy:env. Its account is kept there for a week. ${LAPTOP_RUN}`);
    return 3;
  }
  // What failed here on this tree and asked for one run that passes every step: this is that run, and the record says
  // what it went past, as a run on this laptop would.
  const here = failureLines((readParts(dir, tree)?.failures ?? []).filter((f) => f.refuses)).map((l) => `on this laptop: ${l}`);
  const path = writeStamp(dir, { ...verdict.record, earlierFailures: [...verdict.record.earlierFailures, ...here], ranOn: 'the Mac mini' });
  forget();
  await clean();
  const { flaky } = verdict.record;
  log(`\nverify:mini: FULL PASS on the Mac mini, recorded for deploy:env on this laptop (tree ${tree.slice(0, 12)}, commit ${commit.slice(0, 12)}${flaky.length ? `; ${flaky.length} test(s) passed only on a retry, listed in the record` : ''}): ${path}`);
  return 0;
}

/** Copies the run's log files into a new folder here, as data; returns it, or null when there are none. */
async function copyEvidence({ steady, runId, tmp, log }) {
  const r = await steady(() => remoteCommand(runId, ['files']));
  let files;
  try {
    files = JSON.parse(r.out.toString('utf8'));
  } catch {
    files = [];
  }
  if (r.code !== 0 || !Array.isArray(files) || files.length === 0) return null;
  const dir = mkdtempSync(join(tmp, 'hana-verify-mini-'));
  const missed = [];
  let total = 0;
  for (const [i, f] of files.slice(0, EVIDENCE_FILES).entries()) {
    const path = evidencePath(f?.name, i);
    const size = Number.isSafeInteger(f?.size) && f.size >= 0 ? f.size : Infinity;
    if (size > EVIDENCE_FILE_BYTES || total + size > EVIDENCE_BYTES) {
      missed.push(path);
      continue;
    }
    const got = await steady(() => remoteCommand(runId, ['file', String(i)]), { maxBytes: size });
    if (got.code !== 0 || got.out.length !== size) {
      missed.push(path);
      if (got.code === SSH_FAILED && !got.tooBig) break;
      continue;
    }
    total += size;
    try {
      mkdirSync(dirname(join(dir, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, path), got.out, { flag: 'wx', mode: 0o600 });
    } catch {
      missed.push(path);
    }
  }
  if (files.length > EVIDENCE_FILES) missed.push(`${files.length - EVIDENCE_FILES} more`);
  if (missed.length) log(`verify:mini: not copied: ${missed.slice(0, 20).join(', ')}${missed.length > 20 ? ` and ${missed.length - 20} more` : ''}`);
  return dir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.on('SIGINT', () => {
    console.log('\nverify:mini: no longer watching. A run that started goes on there and nothing is recorded yet: the same command picks it up, --stop stops it.');
    process.exit(130);
  });
  process.exitCode = await main(process.argv.slice(2));
}
