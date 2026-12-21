// Kept browser profiles: one per env and engine, so a run usually finds the test wallet still signed in and signs in
// rarely (each sign-in costs a mail and NEAR reads). A signed-in profile holds the test wallet's session: it lives
// under .secrets/ (gitignored), 0700, made by the runner. Nothing else reads it.
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EngineName } from './engines.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** `.secrets/<env>/live-smoke/profiles/` of this checkout. */
export const profilesRoot = (env: string, repoRoot = REPO_ROOT): string => join(repoRoot, '.secrets', env, 'live-smoke', 'profiles');

/** The engine's profile folder under `root`, made (0700, as every folder above it the runner makes) if missing. */
export function profileDir(root: string, engine: EngineName): string {
  const dir = join(root, engine);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  chmodSync(dir, 0o700);
  return dir;
}
