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
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

/** Writes the stamp of a full pass; returns its path. */
export function writeStamp(dir, { commit, tree, finishedAt, ms, skipped = [] }) {
  mkdirSync(dir, { recursive: true });
  const path = stampFile(dir, tree);
  writeFileSync(path, `${JSON.stringify({ kind: 'verify --full', commit, tree, finishedAt, ms, skipped }, null, 2)}\n`);
  return path;
}

/** The stamp of a tree, or null when there is none or it isn't one verify wrote. */
export function readStamp(dir, tree) {
  let v;
  try {
    v = JSON.parse(readFileSync(stampFile(dir, tree), 'utf8'));
  } catch {
    return null;
  }
  if (v?.kind !== 'verify --full' || v.tree !== tree || typeof v.commit !== 'string' || !HASH.test(v.commit) || typeof v.finishedAt !== 'string' || Number.isNaN(Date.parse(v.finishedAt))) return null;
  const skipped = Array.isArray(v.skipped) ? v.skipped.filter((x) => typeof x === 'string').map((x) => x.slice(0, 300)) : [];
  return { commit: v.commit, tree: v.tree, finishedAt: v.finishedAt, ms: typeof v.ms === 'number' ? v.ms : null, skipped };
}

/** Why a stamp doesn't count for a deploy now, or null when it does. */
export function stampProblem(stamp, { tree, now, maxAgeMs = STAMP_MAX_AGE_MS }) {
  if (!stamp) return `no record that \`pnpm verify --full\` passed on this tree (${tree.slice(0, 12)}): run \`corepack pnpm verify --full\` on this commit first`;
  if (stamp.tree !== tree) return `the recorded full pass is for tree ${stamp.tree.slice(0, 12)}, not this one (${tree.slice(0, 12)})`;
  const age = now - Date.parse(stamp.finishedAt);
  if (age > maxAgeMs) return `the recorded full pass (${stamp.finishedAt}) is older than ${Math.round(maxAgeMs / 86_400_000)} days: new advisories may have appeared since; run \`corepack pnpm verify --full\` again`;
  if (age < -5 * 60_000) return `the recorded full pass (${stamp.finishedAt}) is in the future: run \`corepack pnpm verify --full\` again`;
  return null;
}
