// The record that `pnpm verify --full` passed on a tree (D958): verify.mjs writes it after a full pass on a clean
// checkout, and `pnpm deploy:env` (scripts/deploy-env.ts) reads it before a deploy. It is a guard against forgetting the
// full check, not a security boundary: anyone can write the file by hand.
//
// Where: `<git common dir>/hana-verify/full-<tree>.json`, inside git's own directory, so it is never part of the
// working tree, never committed, and shared by every worktree of the clone (a full pass in a worktree counts for the
// main checkout at the same tree). Keyed by the commit's tree (`git rev-parse HEAD^{tree}`), not the commit: two
// commits with the same tree hold the same code (D950: the pass on PR 176's head counted for the merge commits). A pass
// is written only when the tree was clean (nothing uncommitted, nothing untracked) at the start and at the end, and
// HEAD didn't move. No dependencies beyond Node's standard library (verify.mjs runs without the workspace installed).
//
// D985: a --full pass may be assembled from more than one run. Each --full run on a clean tree also keeps its steps'
// passes in `<git common dir>/hana-verify/parts-<tree>.json` (one step at a time, as each passes, only while the
// checkout is still clean on the HEAD it started on), and what failed in it. `pnpm verify --full --resume` then runs only
// the steps without a pass that still counts (carryOver below: same commit and tree, same checkout, same tools and
// settings, the same commands, at most PARTS_MAX_AGE_MS old; the lockfile, the secrets scan and the advisories always run
// again), and records the full pass only when every step has one. It refuses (every step runs, as a plain --full) when
// an earlier run's failure may have been a never-retried test (a race or a timing-dependent security check). The stamp
// says how many runs it came from, its oldest part, every test that passed only on its retry, and every failure of the
// earlier runs that the resumed run then passed: an assembled pass shows each step passed once on this tree, not that
// the whole check passed in one go.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/** The folder under git's common directory. */
export const STAMP_FOLDER = 'hana-verify';
/** How long a pass counts: new dependency advisories appear without any change here (D950's first run). */
export const STAMP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/** git in `cwd`: { status, stdout }. */
export function gitIn(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return { status: r.status ?? 1, stdout: r.stdout ?? '' };
  };
}

/**
 * The checkout's state for a stamp: HEAD, its tree, whether the working tree is clean (`git status --porcelain`
 * empty, untracked files included) and the stamp folder. null outside a git checkout.
 *
 * @param {(args: string[]) => { status: number, stdout: string }} git
 * @param {string} cwd the checkout (a relative git common dir is relative to it)
 */
export function checkoutState(git, cwd) {
  const head = git(['rev-parse', '--verify', 'HEAD']);
  const tree = git(['rev-parse', '--verify', 'HEAD^{tree}']);
  const status = git(['status', '--porcelain=v1', '--untracked-files=normal']);
  const common = git(['rev-parse', '--git-common-dir']);
  if ([head, tree, status, common].some((r) => r.status !== 0)) return null;
  const h = head.stdout.trim();
  const t = tree.stdout.trim();
  const c = common.stdout.trim();
  if (!HASH.test(h) || !HASH.test(t) || !c) return null;
  return { head: h, tree: t, clean: status.stdout.trim() === '', dir: join(isAbsolute(c) ? c : resolve(cwd, c), STAMP_FOLDER) };
}

/** The stamp file of a tree. */
export function stampFile(dir, tree) {
  if (!HASH.test(tree)) throw new Error('not a tree hash');
  return join(dir, `full-${tree}.json`);
}

/**
 * Why a full pass can't be recorded, or null when it can: the run must be --full and pass, start and end on a clean
 * tree, and end on the HEAD it started on.
 */
export function stampRefusal({ mode, ok, before, after }) {
  if (mode !== 'full') return 'not a --full run';
  if (!ok) return 'the run failed';
  if (!before || !after) return 'not a git checkout';
  if (!before.clean) return 'the tree had uncommitted or untracked changes when the run started';
  if (after.head !== before.head) return 'HEAD moved during the run';
  if (!after.clean) return 'the tree had uncommitted or untracked changes when the run ended';
  return null;
}

/**
 * Writes the stamp of a full pass; returns its path. `runs`: how many verify runs its steps' passes came from (1 for
 * one clean run; more after --resume, D985); `oldestPassAt`: when the oldest of those passes started (its age counts
 * for the 7 days); `flaky`: the tests that passed only on their retry ("<step>: <test>"); `earlierFailures`: what failed in
 * the earlier runs of an assembled pass ("<step>: <test>", or the step and its log), passed on resume; `ranOn`: the machine
 * the check ran on when it wasn't this one (verify-mini.mjs), for whoever reads the file.
 */
export function writeStamp(dir, { commit, tree, finishedAt, ms, skipped = [], runs = 1, oldestPassAt = null, flaky = [], earlierFailures = [], ranOn = null }) {
  mkdirSync(dir, { recursive: true });
  const path = stampFile(dir, tree);
  writeFileSync(path, `${JSON.stringify({ kind: 'verify --full', commit, tree, finishedAt, ms, skipped, runs, ...(oldestPassAt ? { oldestPassAt } : {}), flaky, earlierFailures, ...(ranOn ? { ranOn } : {}) }, null, 2)}\n`);
  return path;
}

const strings = (v, max = 300) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, max)) : []);
const isTime = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** The stamp of a tree, or null when there is none or it isn't one verify wrote. */
export function readStamp(dir, tree) {
  let v;
  try {
    v = JSON.parse(readFileSync(stampFile(dir, tree), 'utf8'));
  } catch {
    return null;
  }
  if (v?.kind !== 'verify --full' || v.tree !== tree || typeof v.commit !== 'string' || !HASH.test(v.commit) || !isTime(v.finishedAt)) return null;
  if (v.oldestPassAt !== undefined && !isTime(v.oldestPassAt)) return null;
  if (v.runs !== undefined && !(Number.isSafeInteger(v.runs) && v.runs >= 1)) return null;
  return {
    commit: v.commit,
    tree: v.tree,
    finishedAt: v.finishedAt,
    ms: typeof v.ms === 'number' ? v.ms : null,
    skipped: strings(v.skipped),
    runs: v.runs ?? 1,
    oldestPassAt: v.oldestPassAt ?? v.finishedAt,
    flaky: strings(v.flaky, 500),
    earlierFailures: strings(v.earlierFailures, 500),
  };
}

/** Why a stamp doesn't count for a deploy now, or null when it does. Its age is its oldest part's (D985). */
export function stampProblem(stamp, { tree, now, maxAgeMs = STAMP_MAX_AGE_MS }) {
  if (!stamp) return `no record that \`pnpm verify --full\` passed on this tree (${tree.slice(0, 12)}): run \`corepack pnpm verify --full\` on this commit first`;
  if (stamp.tree !== tree) return `the recorded full pass is for tree ${stamp.tree.slice(0, 12)}, not this one (${tree.slice(0, 12)})`;
  const oldest = Math.min(Date.parse(stamp.finishedAt), Date.parse(stamp.oldestPassAt ?? stamp.finishedAt));
  const age = now - oldest;
  if (age > maxAgeMs) return `the recorded full pass (${new Date(oldest).toISOString()}) is older than ${Math.round(maxAgeMs / 86_400_000)} days: new advisories may have appeared since; run \`corepack pnpm verify --full\` again`;
  if (now - Date.parse(stamp.finishedAt) < -5 * 60_000) return `the recorded full pass (${stamp.finishedAt}) is in the future: run \`corepack pnpm verify --full\` again`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The steps' passes of --full runs on a tree, for --resume (D985).

/** How long a step's pass can be carried into a later run: outside conditions (advisories, the network) change. */
export const PARTS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** Steps that always run again on --resume: the lockfile (about 2 s; every later step needs node_modules to match it), the
 * secrets scan (it reads the history, which can change without the tree) and the dependency advisories (the network's
 * advisory database changes without the tree). */
export const NEVER_CARRIED = Object.freeze(['install', 'secrets', 'audit']);
/** The parts file's format; another one is not read. */
export const PARTS_VERSION = 2;

/** The parts file of a tree. */
export function partsFile(dir, tree) {
  if (!HASH.test(tree)) throw new Error('not a tree hash');
  return join(dir, `parts-${tree}.json`);
}

/**
 * A new, empty parts record for a run on a clean tree: what every carried pass must match.
 *
 * @param {{ tree: string, commit: string, checkout: string, tools: string, settings: string, settingNames: string[] }} o
 *   tools: the hash of the tools the steps ran with (verify.mjs toolFingerprint); settings: the hash of the environment
 *   (verify.mjs settingsFingerprint), and the names in it (never the values: only to say which were added or removed)
 */
export function newParts({ tree, commit, checkout, tools, settings, settingNames = [] }) {
  return { kind: 'verify --full parts', version: PARTS_VERSION, tree, commit, checkout, tools, settings, settingNames, steps: {}, failures: [] };
}

/** Writes the parts record (atomically enough for one writer: the verify lock); returns its path. */
export function writeParts(dir, parts) {
  mkdirSync(dir, { recursive: true });
  const path = partsFile(dir, parts.tree);
  // Atomically: a temporary file in the same folder, renamed over the record, so a reader (another run, a resume)
  // never sees half a record.
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(parts, null, 2)}\n`);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return path;
}

/** The parts record of a tree, or null when there is none or it isn't one this verify wrote. */
export function readParts(dir, tree) {
  let v;
  try {
    v = JSON.parse(readFileSync(partsFile(dir, tree), 'utf8'));
  } catch {
    return null;
  }
  if (v?.kind !== 'verify --full parts' || v.version !== PARTS_VERSION || v.tree !== tree) return null;
  if (typeof v.commit !== 'string' || !HASH.test(v.commit) || typeof v.checkout !== 'string' || typeof v.tools !== 'string' || typeof v.settings !== 'string') return null;
  if (typeof v.steps !== 'object' || v.steps === null || !Array.isArray(v.failures)) return null;
  const steps = {};
  for (const [id, p] of Object.entries(v.steps)) {
    if (typeof p?.fingerprint !== 'string' || !isTime(p.startedAt) || !isTime(p.finishedAt) || typeof p.run !== 'string') continue;
    steps[id] = { fingerprint: p.fingerprint, startedAt: p.startedAt, finishedAt: p.finishedAt, run: p.run, flaky: strings(p.flaky, 500) };
  }
  // A failure that can't be read is kept as one that refuses --resume: its reason unknown is no reason to carry on.
  const failures = v.failures.map((f) =>
    typeof f?.step === 'string' && typeof f.title === 'string' && typeof f.run === 'string'
      ? { step: f.step, title: f.title, run: f.run, tests: strings(f.tests, 500), log: typeof f.log === 'string' ? f.log : null, evidence: typeof f.evidence === 'string' ? f.evidence : null, refuses: typeof f.refuses === 'string' ? f.refuses : null }
      : { step: '?', title: '(an unreadable failure record)', run: '?', tests: [], log: null, evidence: null, refuses: 'an earlier failure could not be read' },
  );
  return { ...v, settingNames: strings(v.settingNames, 200), steps, failures };
}

/**
 * What a failure of an earlier run says in a stamp: one line per named test, or the step and its log.
 *
 * @param {{ title: string, tests: string[], log: string | null }[]} failures
 */
export function failureLines(failures) {
  return failures.flatMap((f) => (f.tests.length ? f.tests.map((t) => `${f.title}: ${t}`) : [`${f.title}: (no test named; log ${f.log ?? 'gone'})`]));
}

/** Why the earlier failures don't let --resume carry anything, or null: one that was, or may have been, a never-retried
 * test, an earlier run that never finished, or a checkout that changed during a run (verify.mjs passKeeper). */
export function failuresRefusal(failures) {
  const f = failures.find((x) => x.refuses);
  return f ? `an earlier run left a failure no resume may pass over: ${f.title}: ${f.refuses}; that needs one run of \`corepack pnpm verify --full\` that passes every step by itself` : null;
}

/**
 * Which steps' passes a --resume run may carry over, and why each other one isn't (D985). Conservative: nothing is
 * carried unless the record is for this commit and tree, this checkout, the same tools and the same settings, and no
 * earlier failure refuses it (failuresRefusal); then a step's pass is carried only when its commands are the same (its
 * fingerprint) and it finished at most PARTS_MAX_AGE_MS ago (and not in the future); NEVER_CARRIED steps never are.
 *
 * @param {object | null} parts readParts
 * @param {{ tree: string, commit: string, checkout: string, tools: string, settings: string, settingNames?: string[],
 *   steps: { id: string, fingerprint: string }[], now: number, maxAgeMs?: number }} o steps: the steps this run would
 *   run (not skipped)
 * @returns {{ refused: string | null, carried: Map<string, object>, dropped: { id: string, why: string }[] }}
 */
export function carryOver(parts, { tree, commit, checkout, tools, settings, settingNames = [], steps, now, maxAgeMs = PARTS_MAX_AGE_MS }) {
  const none = (refused) => ({ refused, carried: new Map(), dropped: [] });
  if (!parts) return none('no earlier --full run on this tree left passes to carry over');
  if (parts.tree !== tree) return none(`the passes are for tree ${parts.tree.slice(0, 12)}, not this one`);
  if (parts.commit !== commit) return none(`the passes are for commit ${parts.commit.slice(0, 12)}, not this one (${commit.slice(0, 12)})`);
  if (parts.checkout !== checkout) return none(`the passes were made in another checkout (${parts.checkout})`);
  if (parts.tools !== tools) return none('the tools changed since (Node, pnpm, git, gitleaks, Rust, cargo-near, cargo-audit, Foundry, or the platform)');
  if (parts.settings !== settings) {
    const added = settingNames.filter((n) => !parts.settingNames.includes(n));
    const removed = parts.settingNames.filter((n) => !settingNames.includes(n));
    const which = added.length || removed.length ? `${added.length ? `set now: ${added.join(', ')}` : ''}${added.length && removed.length ? '; ' : ''}${removed.length ? `unset now: ${removed.join(', ')}` : ''}` : 'a value changed (the names are the same; values are never kept, so which one is not known)';
    return none(`the environment changed since (${which}), or a file one of them names (verify.mjs FINGERPRINT_FILES)`);
  }
  const refusal = failuresRefusal(parts.failures ?? []);
  if (refusal) return none(refusal);
  const carried = new Map();
  const dropped = [];
  for (const s of steps) {
    const p = parts.steps[s.id];
    if (!p) continue;
    if (NEVER_CARRIED.includes(s.id)) dropped.push({ id: s.id, why: 'always runs again' });
    else if (p.fingerprint !== s.fingerprint) dropped.push({ id: s.id, why: 'its commands changed' });
    else if (now - Date.parse(p.finishedAt) > maxAgeMs) dropped.push({ id: s.id, why: `its pass (${p.finishedAt}) is older than ${Math.round(maxAgeMs / 3_600_000)} hours` });
    else if (Date.parse(p.finishedAt) - now > 5 * 60_000) dropped.push({ id: s.id, why: `its pass (${p.finishedAt}) is in the future` });
    else carried.set(s.id, p);
  }
  return { refused: null, carried, dropped };
}

/**
 * What an assembled full pass says about its parts: how many runs, its oldest part's start, every flaky test; and why
 * it can't be recorded (a part past PARTS_MAX_AGE_MS by the time the run ends), or null.
 *
 * @param {object[]} parts every step's pass the full pass is made of (carried and this run's)
 */
export function assembled(parts, { now, maxAgeMs = PARTS_MAX_AGE_MS }) {
  const runs = new Set(parts.map((p) => p.run)).size || 1;
  const oldest = parts.length ? Math.min(...parts.map((p) => Date.parse(p.startedAt))) : now;
  const stale = parts.find((p) => now - Date.parse(p.finishedAt) > maxAgeMs);
  return {
    runs,
    oldestPassAt: new Date(oldest).toISOString(),
    flaky: parts.flatMap((p) => p.flaky ?? []),
    problem: stale ? `a carried pass (${stale.finishedAt}) became older than ${Math.round(maxAgeMs / 3_600_000)} hours before this run ended` : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Routine passes: `pnpm verify` and `--quick` on a tree that already passed the same run (docs/operations.md "CI and
// git"). A run that passes on a clean checkout records `pass-<mode>-<tree>.json` with a hash of what it ran (each
// step's commands, the tools, the settings: verify.mjs routinePlan); the next run of that mode on the same tree, with the
// same hash, runs only the lockfile and the secrets scan (NEVER_CARRIED: the history can change with the tree the same)
// and carries the rest. --full never writes or reads one: its record is `full-<tree>.json` alone, which deploy:env
// reads, so a routine pass can never stand in for a full one.

/** The modes a routine pass is kept for. */
export const PASS_MODES = Object.freeze(['quick', 'default']);
/** How long a routine pass counts: the next day's run checks again (a clock-dependent test, a flaky one). */
export const PASS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The routine pass file of a mode and tree. */
export function passFile(dir, mode, tree) {
  if (!PASS_MODES.includes(mode)) throw new Error(`no routine pass for ${mode === 'full' ? '--full (its record is the full stamp)' : JSON.stringify(mode)}`);
  if (!HASH.test(tree)) throw new Error('not a tree hash');
  return join(dir, `pass-${mode}-${tree}.json`);
}

/**
 * Writes a routine pass; returns its path. `plan`: verify.mjs routinePlan's hash; `steps`: the ids of the steps that ran
 * and passed; `flaky`: per step id, the tests that passed only on their retry (carried and named again by a skipped run);
 * `checkout`: the real path of the checkout it ran in. The folder is shared by every worktree of the repository, and
 * another worktree of the same tree has its own installed packages and built files, so a pass counts in its own only.
 */
export function writePass(dir, { mode, tree, commit, finishedAt, plan, steps, flaky = {}, checkout }) {
  if (typeof checkout !== 'string' || !isAbsolute(checkout)) throw new Error('a routine pass needs the absolute path of its checkout');
  const path = passFile(dir, mode, tree);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ kind: 'verify routine pass', mode, tree, commit, checkout, finishedAt, plan, steps, flaky }, null, 2)}\n`);
  renameSync(tmp, path);
  return path;
}

/** The routine pass of a mode and tree, or null when there is none or it isn't one verify wrote. */
export function readPass(dir, mode, tree) {
  let v;
  try {
    v = JSON.parse(readFileSync(passFile(dir, mode, tree), 'utf8'));
  } catch {
    return null;
  }
  if (v?.kind !== 'verify routine pass' || v.mode !== mode || v.tree !== tree || typeof v.commit !== 'string' || !HASH.test(v.commit)) return null;
  if (!isTime(v.finishedAt) || typeof v.plan !== 'string' || !Array.isArray(v.steps)) return null;
  const flaky = {};
  for (const [k, list] of Object.entries(v.flaky && typeof v.flaky === 'object' ? v.flaky : {})) flaky[k] = strings(list, 500);
  const checkout = typeof v.checkout === 'string' && isAbsolute(v.checkout) ? v.checkout : null;
  return { mode, tree, commit: v.commit, checkout, finishedAt: v.finishedAt, plan: v.plan, steps: strings(v.steps), flaky };
}

/** Why a routine pass doesn't let this run skip its steps, or null when it does. */
export function passProblem(pass, { mode, tree, plan, steps, now, checkout, maxAgeMs = PASS_MAX_AGE_MS }) {
  if (!PASS_MODES.includes(mode)) return `${mode} runs every step`;
  if (!pass) return 'no earlier pass of this tree';
  if (pass.mode !== mode || pass.tree !== tree) return 'the earlier pass is of another run';
  if (!pass.checkout || pass.checkout !== checkout) return `it ran in another checkout (${pass.checkout ?? 'not recorded'})`;
  if (pass.plan !== plan) return 'it ran other steps or commands, or with other tools or settings';
  const age = now - Date.parse(pass.finishedAt);
  if (age > maxAgeMs) return `it is older than ${Math.round(maxAgeMs / 3_600_000)} hours`;
  if (age < -5 * 60_000) return 'it is in the future';
  const missing = steps.filter((id) => !pass.steps.includes(id));
  if (missing.length) return `it has no pass for ${missing.join(', ')}`;
  return null;
}
