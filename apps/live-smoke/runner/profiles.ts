// The runner's private folder per env: `.secrets/<env>/live-smoke/` of the main checkout (shared by every worktree,
// so the cool-down stamp and the kept profiles are one per machine, not one per checkout). Kept browser profiles, one
// per env and engine, live in its `profiles/`: a signed-in profile holds the test wallet's session. Every folder is
// the current user's, 0700, never a symlink; the runner makes them and nothing else reads them.
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EngineName } from './engines.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** The main checkout's root: the folder holding git's common dir (a linked worktree's `.git` is a file). */
export function mainCheckoutRoot(root = REPO_ROOT): string {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  const common = r.status === 0 ? r.stdout.trim() : '';
  if (!common) return root;
  const dir = isAbsolute(common) ? common : resolve(root, common);
  return basename(dir) === '.git' ? dirname(dir) : root;
}

/** `.secrets/<env>/live-smoke/` of the main checkout. */
export const liveSmokeSecretsDir = (env: string, root = mainCheckoutRoot()): string => join(root, '.secrets', env, 'live-smoke');

/** `.secrets/<env>/live-smoke/profiles/`. */
export const profilesRoot = (env: string, root?: string): string => join(liveSmokeSecretsDir(env, root), 'profiles');

/** The shared cool-down stamp: `.secrets/<env>/live-smoke/last-run.json`. */
export const lastRunStamp = (env: string, root?: string): string => join(liveSmokeSecretsDir(env, root), 'last-run.json');

/**
 * `dir` as a private folder: made 0700 if missing; an existing one must be a real folder (lstat: never a symlink)
 * owned by `uid`, and is set back to 0700 if it is open to others. Throws otherwise.
 */
export function privateDir(dir: string, uid: number | undefined = process.getuid?.()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} must be a folder, not a link or a file`);
  if (uid !== undefined && st.uid !== uid) throw new Error(`${dir} belongs to another user (uid ${st.uid})`);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

/** The engine's profile folder under `root` (`.secrets/<env>/live-smoke/profiles`): every level private. */
export function profileDir(root: string, engine: EngineName, uid?: number): string {
  privateDir(dirname(root), uid);
  privateDir(root, uid);
  return privateDir(join(root, engine), uid);
}

/** Removes every kept profile under `root` (`--reset-profiles`). A symlink in its place is refused, not followed. */
export function removeProfiles(root: string): boolean {
  let st;
  try {
    st = lstatSync(root);
  } catch {
    return false;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${root} must be a folder, not a link or a file`);
  rmSync(root, { recursive: true, force: true });
  return true;
}
