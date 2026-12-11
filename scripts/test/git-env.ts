// The variables a git hook sets that point every git command at one repository, whatever its working directory: the
// pre-push hook runs `pnpm verify`, so a test that runs git in a temporary repository would otherwise act on the clone
// the hook runs in (GIT_CEILING_DIRECTORIES doesn't stop them). The tests that run git remove them for their file.
import { afterAll, beforeAll } from 'vitest';

/** Set by git for a hook (or by a person), each overriding where git finds the repository, its index or objects. */
export const GIT_REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'] as const;

/** Removes GIT_REPO_ENV from `env`; returns a function that puts back what was there. */
export function scrubGitRepoEnv(env: NodeJS.ProcessEnv = process.env): () => void {
  const saved = GIT_REPO_ENV.filter((k) => k in env).map((k) => [k, env[k]] as const);
  for (const k of GIT_REPO_ENV) delete env[k];
  return () => {
    for (const k of GIT_REPO_ENV) delete env[k];
    for (const [k, v] of saved) env[k] = v;
  };
}

/** For the calling file (or describe): GIT_REPO_ENV removed from process.env before its tests, put back after. */
export function withoutGitRepoEnv(): void {
  let restore = () => {};
  beforeAll(() => {
    restore = scrubGitRepoEnv();
  });
  afterAll(() => restore());
}
