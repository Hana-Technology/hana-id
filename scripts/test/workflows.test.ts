// The GitHub Actions workflows stay free and safe in a public repository (D857; docs/operations.md "CI and git"):
// every job on a standard GitHub-hosted runner (larger runners are billed even for public repositories), every
// action pinned to a commit, no `pull_request_target` (a fork's PR would run with secrets and a write token), read-only
// permissions at the top of each workflow and no write grant in CI, every artifact small-lived (at most 3 days), a
// timeout on every job. Parsed with a real YAML parser, so a flow-style or quoted value can't slip past.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error plain JavaScript, no types (as in verify.test.ts)
import { workspacePackages } from '../verify.mjs';

type Step = { id?: string; uses?: string; with?: Record<string, unknown>; if?: string; run?: string; env?: Record<string, unknown> };
type Job = { strategy?: { 'fail-fast'?: unknown; matrix?: Record<string, unknown> }; needs?: unknown; if?: string; 'runs-on'?: unknown; 'timeout-minutes'?: unknown; permissions?: unknown; steps?: Step[]; uses?: string; environment?: unknown; env?: Record<string, unknown>; outputs?: Record<string, unknown> };
type Workflow = { on?: unknown; permissions?: unknown; jobs?: Record<string, Job> };

const DIR = join(repoRoot, '.github', 'workflows');
const files = readdirSync(DIR).filter((f) => /\.ya?ml$/u.test(f)).sort();
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
/** The file without its comments (a `#` at a line's start or after a space): what GitHub runs, not what it says. */
const code = (f: string) => read(f).replace(/(^|\s)#.*$/gmu, '$1');
const load = (f: string) => parse(read(f)) as Workflow;
/** The `on:` triggers' names (a string, a list or a map). */
const triggers = (on: unknown): string[] => (typeof on === 'string' ? [on] : Array.isArray(on) ? on.map(String) : Object.keys((on as object) ?? {}));
const steps = (w: Workflow) => Object.entries(w.jobs ?? {}).flatMap(([id, j]) => (j.steps ?? []).map((s) => ({ id, s })));

/** The permission scopes a workflow or job may hold at the top: read-only, or none. */
function onlyRead(p: unknown): boolean {
  if (p === undefined) return false; // the repository default applies (write for this repo): always state it
  if (typeof p === 'object' && p !== null && !Array.isArray(p)) return Object.values(p).every((v) => v === 'read' || v === 'none');
  return false; // 'read-all' / 'write-all' / anything else: broader than needed
}

/** A part of a test matrix; `packages` is what `pnpm -r` is filtered by. */
type Part = { part: string; packages?: string };

/** Fails unless every workspace package that has a `test` script, and one added tomorrow, is in exactly one test group. */
function expectEveryPackageInOneGroup(parts: Part[]): void {
  const all = workspacePackages() as { name: string; dir: string }[];
  const tested = all.filter(({ dir }) => (JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.test !== undefined).map((p) => p.name);
  expect(tested.length).toBeGreaterThan(20);
  const groups = parts.filter((p) => p.packages !== undefined).map((p) => {
    const filters = p.packages!.split(' ').map((f) => {
      // Whole package names only, so what pnpm selects can be told here: no pattern, folder, `...` or git range.
      const m = /^--filter=(!?)(@hana-id\/[a-z0-9-]+)$/u.exec(f);
      expect(m, f).not.toBeNull();
      expect(all.map((x) => x.name), `${f} names no package`).toContain(m![2]);
      return { not: m![1] === '!', name: m![2]! };
    });
    const named = filters.map((f) => f.name);
    // pnpm: only exclusions select every other package; a group never mixes the two.
    expect(new Set(filters.map((f) => f.not)).size, p.packages).toBe(1);
    return { part: p.part, exclusive: filters[0]!.not, has: (name: string) => named.includes(name) !== filters[0]!.not };
  });
  for (const name of [...tested, '@hana-id/a-new-package']) expect(groups.filter((g) => g.has(name)).map((g) => g.part), name).toHaveLength(1);
  expect(groups.filter((g) => g.exclusive)).toHaveLength(1);
}

describe('every workflow', () => {
  it('finds the four workflows', () => {
    expect(files).toEqual(['ci.yml', 'identity-probe.yml', 'publish-sdk.yml', 'service-check.yml']);
  });

  for (const f of files) {
    describe(f, () => {
      const w = load(f);
      const jobs = Object.entries(w.jobs ?? {});

      it('has jobs', () => expect(jobs.length).toBeGreaterThan(0));

      it('runs every job on ubuntu-latest (a standard runner; a larger one is billed even when public)', () => {
        for (const [id, j] of jobs) expect(j['runs-on'], `${f} ${id}`).toBe('ubuntu-latest');
      });

      it('gives every job a timeout of at most an hour', () => {
        for (const [id, j] of jobs) {
          expect(typeof j['timeout-minutes'], `${f} ${id}`).toBe('number');
          expect(j['timeout-minutes'] as number, `${f} ${id}`).toBeGreaterThan(0);
          expect(j['timeout-minutes'] as number, `${f} ${id}`).toBeLessThanOrEqual(60);
        }
      });

      it('pins every action to a full commit SHA (no reusable workflows, no local or docker actions)', () => {
        for (const [id, j] of jobs) expect(j.uses, `${f} ${id}: a reusable workflow`).toBeUndefined();
        for (const { id, s } of steps(w)) if (s.uses !== undefined) expect(s.uses, `${f} ${id}`).toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/u);
        // A `uses:` the parser didn't see as a step's (a typo'd key) still has to be pinned.
        for (const m of code(f).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gmu)) expect(m[1], `${f}`).toMatch(/@[0-9a-f]{40}$/u);
      });

      it('never uses pull_request_target or workflow_run (they run with secrets and a write token for fork code)', () => {
        expect(triggers(w.on)).not.toContain('pull_request_target');
        expect(triggers(w.on)).not.toContain('workflow_run');
        expect(code(f)).not.toContain('pull_request_target');
      });

      it('holds read-only permissions at the top', () => {
        expect(onlyRead(w.permissions), JSON.stringify(w.permissions)).toBe(true);
      });

      it('checks every downloaded file against a sha256 pinned in the workflow (no unverified binary runs)', () => {
        for (const [id, j] of jobs) {
          for (const st of j.steps ?? []) {
            const run = st.run ?? '';
            const downloads = [...run.matchAll(/\b(?:curl|wget)\b[^\n]*/gu)].map((m) => m[0]);
            if (downloads.length === 0) continue;
            const where = `${f} ${id}: ${downloads[0]}`;
            // Fetching a page into a pipe that runs it is never allowed.
            expect(run, where).not.toMatch(/\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z)?sh\b/u);
            // Every download writes a file (-o / -O), and as many checks as downloads follow it.
            for (const d of downloads) expect(d, where).toMatch(/\s-(?:o|O)\s|\s-\w*[oO]\s/u);
            expect((run.match(/sha256sum -c -/gu) ?? []).length, where).toBeGreaterThanOrEqual(downloads.length);
            // Each check reads a pinned hash: a *_SHA256 variable of 64 hex characters in the step's or the job's env.
            const env = { ...(j.env ?? {}), ...(st.env ?? {}) };
            const pinned = Object.entries(env).filter(([k, v]) => /_SHA256$/u.test(k) && /^[0-9a-f]{64}$/u.test(String(v))).map(([k]) => k);
            expect(pinned.length, where).toBeGreaterThan(0);
            for (const m of run.matchAll(/echo "\$\{?(\w+)\}?\s+[^"]+" \| sha256sum -c -/gu)) expect(pinned, where).toContain(m[1]);
            expect((run.match(/echo "\$\{?\w+\}?\s+[^"]+" \| sha256sum -c -/gu) ?? []).length, where).toBe((run.match(/sha256sum -c -/gu) ?? []).length);
          }
        }
      });

      it('keeps every artifact at most 3 days (the SDK tarballs of a publish run: 7)', () => {
        for (const { id, s } of steps(w)) {
          if (!s.uses?.startsWith('actions/upload-artifact@')) continue;
          const days = s.with?.['retention-days'];
          expect(typeof days, `${f} ${id}: retention-days`).toBe('number');
          expect(days as number, `${f} ${id}`).toBeGreaterThan(0);
          // About 1.7 MB, only on a hand-started publish: kept a week so "Re-run failed jobs" can finish a
          // half-finished publish with the same tarballs.
          const max = f === 'publish-sdk.yml' && s.with?.name === 'sdk-tarballs' ? 7 : 3;
          expect(days as number, `${f} ${id}`).toBeLessThanOrEqual(max);
        }
      });
    });
  }
});

describe('service-check.yml', () => {
  const w = load('service-check.yml');

  it('runs hourly and by hand only, never for a pull request (it reads a secret)', () => {
    expect(triggers(w.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect((w.on as { schedule: { cron: string }[] }).schedule).toEqual([{ cron: '43 * * * *' }]);
  });

  it('gives its one secret to the check step alone, and leaves no credentials in the checkout', () => {
    expect([...code('service-check.yml').matchAll(/secrets\.(\w+)/gu)].map((m) => m[1])).toEqual(['SERVICE_CHECK_TARGETS']);
    const holders = steps(w).filter(({ s }) => JSON.stringify(s).includes('secrets.'));
    expect(holders.map(({ s }) => s.run)).toEqual(['pnpm --filter @hana-id/scripts run service-check sandbox-dev']);
    for (const { s } of steps(w)) if (s.uses?.startsWith('actions/checkout@')) expect(s.with?.['persist-credentials']).toBe(false);
  });
});

describe('ci.yml', () => {
  const w = load('ci.yml');
  const jobs = Object.entries(w.jobs ?? {});

  it('runs on PRs, after a merge into next, develop or main, and by hand; no schedule (D857)', () => {
    const on = w.on as Record<string, { branches?: string[]; types?: string[] } | null>;
    expect(Object.keys(on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    // GitHub's three defaults, and the moment a draft is marked ready (its browser tests run then; D1248).
    expect(on.pull_request).toEqual({ types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] });
    expect(on.push?.branches).toEqual(['develop', 'next', 'main']);
  });

  it('grants no job a write permission, and only the changes job anything beyond contents: read', () => {
    expect(w.permissions).toEqual({ contents: 'read' });
    for (const [id, j] of jobs) {
      if (j.permissions === undefined) continue;
      expect(onlyRead(j.permissions), `${id}: ${JSON.stringify(j.permissions)}`).toBe(true);
      if (id !== 'changes') expect(j.permissions, id).toEqual({ contents: 'read' });
    }
    expect(jobs.find(([id]) => id === 'changes')?.[1].permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  it('reads no secret and uses no environment (a fork PR gets neither; nothing here should need one)', () => {
    // An expression naming the secrets context (`secrets.X`, `secrets['X']`, `toJSON(secrets)`), or passing them on.
    for (const m of code('ci.yml').matchAll(/\$\{\{([^}]*)\}\}/gu)) expect(m[1], m[0]).not.toMatch(/\bsecrets\b/u);
    expect(code('ci.yml')).not.toMatch(/secrets:\s*inherit/u);
    for (const [id, j] of jobs) expect(j.environment, id).toBeUndefined();
  });

  it('leaves no credentials in any checkout', () => {
    for (const { id, s } of steps(w)) if (s.uses?.startsWith('actions/checkout@')) expect(s.with?.['persist-credentials'], id).toBe(false);
  });

  it('uploads artifacts only on a failure', () => {
    const uploads = steps(w).filter(({ s }) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(uploads.length).toBeGreaterThan(0);
    for (const { id, s } of uploads) expect(s.if, id).toMatch(/^failure\(\)/u);
  });

  it('runs Playwright as one job per browser and quarter, side by side, none cancelling the others (D1203, D1224)', () => {
    const pw = w.jobs?.playwright;
    expect(pw?.needs).toBe('changes');
    expect(pw?.if).toBe("needs.changes.outputs.e2e == 'true' && !(github.event_name == 'pull_request' && github.event.pull_request.draft)");
    expect(pw?.strategy?.['fail-fast']).toBe(false);
    expect(pw?.strategy?.matrix).toEqual({ browser: '${{ fromJSON(needs.changes.outputs.playwright_browsers) }}', shard: [1, 2, 3, 4] });
    expect(pw?.['timeout-minutes']).toBe(40);
    const runs = (pw?.steps ?? []).map((s) => s.run ?? '');
    expect(runs).toContain('pnpm exec playwright install --with-deps "$BROWSER"');
    // Every quarter of `[1, 2, 3, 4]` out of 4: together the whole suite.
    expect(runs).toContain('pnpm run e2e --forbid-only --project "$BROWSER" --shard "$SHARD/4"');
    expect((pw?.steps ?? []).find((s) => s.run?.includes('$SHARD'))?.env?.SHARD).toBe('${{ matrix.shard }}');
    for (const s of pw?.steps ?? []) if (s.run?.includes('$BROWSER')) expect(s.env?.BROWSER, s.run).toBe('${{ matrix.browser }}');
    // upload-artifact refuses a name another job of the run already used: one per browser, quarter and attempt.
    const upload = (pw?.steps ?? []).find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with?.name).toBe('playwright-report-${{ matrix.browser }}-${{ matrix.shard }}-${{ github.run_attempt }}');
  });

  it('skips only the browser tests on a draft PR, and says so: “Full run” needs every other job and is skipped there (D1248)', () => {
    const notDraft = "!(github.event_name == 'pull_request' && github.event.pull_request.draft)";
    expect(jobs.filter(([, j]) => j.if?.includes('draft')).map(([id]) => id)).toEqual(['playwright', 'full-run']);
    const full = w.jobs?.['full-run'];
    expect((full as { name?: string }).name).toBe('Full run');
    expect(full?.if).toBe(`\${{ !cancelled() && ${notDraft} }}`);
    // Every job of the file, one added tomorrow too.
    expect([...(full?.needs as string[])].sort()).toEqual(jobs.map(([id]) => id).filter((id) => id !== 'full-run').sort());
    expect(full?.steps).toHaveLength(1);
    const step = full!.steps![0]!;
    expect(step.env).toEqual({ RESULTS: '${{ toJSON(needs) }}' });
    const run = (r: Record<string, string>) =>
      spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run!], { env: { PATH: process.env.PATH, RESULTS: JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, result]) => [k, { result, outputs: {} }]))) } }).status;
    const ok = { changes: 'success', typescript: 'success', playwright: 'success' };
    expect(run(ok)).toBe(0);
    expect(run({ ...ok, playwright: 'skipped' })).toBe(0);
    for (const bad of ['failure', 'cancelled']) for (const job of Object.keys(ok)) expect(run({ ...ok, [job]: bad }), `${job} ${bad}`).not.toBe(0);
    expect(run({ ...ok, changes: 'skipped' })).not.toBe(0);
  });

  /** The TypeScript job's matrix: one part without `packages` (the typecheck and the anvil lanes), then the test groups. */
  const parts = (w.jobs?.typescript?.strategy?.matrix?.include ?? []) as Part[];

  it('tests every workspace package that has a `test` script in exactly one group, a new package too (D1224)', () => {
    expectEveryPackageInOneGroup(parts);
  });

  it('typechecks, runs both anvil lanes and every group’s tests whatever fails, and still fails the job (2026-12-22, D1224)', () => {
    const ts = w.jobs?.typescript;
    const all = ts?.steps ?? [];
    expect(ts?.strategy?.['fail-fast']).toBe(false);
    expect(Object.keys(ts?.strategy?.matrix ?? {})).toEqual(['include']);
    expect(parts.filter((p) => p.packages === undefined)).toHaveLength(1);
    const step = (run: string) => all.find((s) => s.run === run);
    expect(step('pnpm install --frozen-lockfile')).toEqual({ id: 'install', run: 'pnpm install --frozen-lockfile' });
    expect(step('pnpm -r typecheck')?.if).toBe('${{ !matrix.packages }}');
    // `--no-bail`: pnpm goes on to the other packages after one fails, and exits non-zero at the end.
    expect(step('pnpm -r $PACKAGES --no-bail --workspace-concurrency=2 test')).toEqual({
      if: '${{ matrix.packages }}', run: 'pnpm -r $PACKAGES --no-bail --workspace-concurrency=2 test', env: { PACKAGES: '${{ matrix.packages }}' },
    });
    // After a failed typecheck too, never after a failed install or in a cancelled run.
    for (const p of ['api', 'core']) expect(step(`pnpm --filter @hana-id/${p} run test:anvil`)?.if, p).toBe("${{ !cancelled() && steps.install.outcome == 'success' && !matrix.packages }}");
    // No `continue-on-error` and no `|| true`: a failed step fails the job.
    for (const s of all) {
      expect((s as Record<string, unknown>)['continue-on-error'], s.run).toBeUndefined();
      expect(s.run ?? '', s.run).not.toMatch(/\|\|\s*(true|:)/u);
    }
    expect(ts?.['timeout-minutes']).toBe(30);
  });

  it('runs every sandbox test file in exactly one part, and the API’s sandbox tests beside the one that builds the stamps wasm (D1224)', () => {
    const e2e = w.jobs?.e2e;
    expect(e2e?.strategy?.['fail-fast']).toBe(false);
    const include = (e2e?.strategy?.matrix?.include ?? []) as { part: string; targets: string; api?: boolean }[];
    const targets = include.flatMap((p) => [...p.targets.matchAll(/--test (\S+)/gu)].map((m) => m[1]));
    const testFiles = readdirSync(join(repoRoot, 'contracts', 'integration-tests', 'tests')).filter((f) => f.endsWith('.rs')).map((f) => f.slice(0, -3));
    expect(targets.sort()).toEqual(testFiles.sort());
    expect(include.filter((p) => p.targets.includes('--lib'))).toHaveLength(1);
    const run = (e2e?.steps ?? []).find((s) => s.run?.startsWith('cargo test'));
    expect(run).toEqual({ run: 'cargo test --locked $TARGETS -- --test-threads=8', env: { TARGETS: '${{ matrix.targets }}' } });
    expect(include.filter((p) => p.api).map((p) => p.targets.includes('--test stamps'))).toEqual([true]);
    expect((e2e?.steps ?? []).find((s) => s.run === 'pnpm --filter @hana-id/api run test:sandbox')?.if).toBe('${{ matrix.api }}');
  });

  it('cancels a superseded run of the same PR, never a run on a pushed branch', () => {
    expect((parse(read('ci.yml')) as { concurrency?: unknown }).concurrency).toEqual({ group: 'ci-${{ github.event_name }}-${{ github.ref }}', 'cancel-in-progress': "${{ github.event_name == 'pull_request' }}" });
  });
});

describe('publish-sdk.yml', () => {
  const w = load('publish-sdk.yml');
  const jobs = w.jobs ?? {};
  const ids = Object.keys(jobs);
  const needs = (id: string) => [jobs[id]?.needs ?? []].flat() as string[];
  const runs = (id: string) => (jobs[id]?.steps ?? []).map((s) => s.run ?? '').filter((run) => run !== '');
  const TEST = 'pnpm -r $PACKAGES --no-bail --workspace-concurrency=2 test';
  const INSTALL = 'pnpm install --frozen-lockfile';
  /** The build job's Pack step, whole. */
  const PACK = [
    'mkdir -p "$RUNNER_TEMP/packs"',
    'for p in core web react sodax; do',
    '  (cd "packages/$p" && pnpm pack --pack-destination "$RUNNER_TEMP/packs")',
    'done',
    'ls -l "$RUNNER_TEMP/packs"',
    'cd "$RUNNER_TEMP/packs"',
    '[ "$(ls -1 | wc -l)" -eq 4 ] || { echo "::error::expected exactly four tarballs"; exit 1; }',
    'sha256sum hana-id-*.tgz',
    "{ echo 'sums<<SUMS_END'; sha256sum hana-id-*.tgz; echo 'SUMS_END'; } >> \"$GITHUB_OUTPUT\"",
    '',
  ].join('\n');
  /** Everything that must pass before a tarball is made: every job but the two that make and publish them. */
  const before = ids.filter((id) => id !== 'build' && id !== 'publish');

  it('gives id-token: write and the npm-publish environment to the publish job alone, and no other job any write', () => {
    expect(w.permissions).toEqual({ contents: 'read' });
    for (const [id, j] of Object.entries(jobs)) {
      if (id === 'publish') {
        expect(j.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
        expect(j.environment).toBe('npm-publish');
      } else {
        expect(j.permissions, id).toEqual(id === 'gate' ? { contents: 'read', actions: 'read' } : { contents: 'read' });
        expect(j.environment, id).toBeUndefined();
      }
    }
    // The one secret the file names is the gate's check that there is none.
    expect(steps(w).filter(({ s }) => JSON.stringify(s).includes('secrets')).map(({ id }) => id)).toEqual(['gate']);
  });

  it('packs only after every other job succeeded: one that failed, was cancelled or was skipped stops the publish', () => {
    // Read from the file, so a check added as a job of its own must be added to the build job too.
    expect(before).toEqual(expect.arrayContaining(['gate', 'tag', 'typecheck', 'tests', 'pack-check']));
    expect([...needs('build')].sort()).toEqual([...before].sort());
    // Each result by name, joined by `&&` and nothing else. A matrix job's result is `success` only when all its parts'
    // are.
    const all = (id: string) => (jobs[id]?.if ?? '').trim().split(/\s*&&\s*/u).sort();
    const ready = "needs.gate.outputs.ready == 'true'";
    expect(all('build')).toEqual([ready, ...before.map((id) => `needs.${id}.result == 'success'`)].sort());
    expect(needs('publish')).toEqual(['gate', 'build']);
    expect(all('publish')).toEqual([ready, "needs.build.result == 'success'", "startsWith(github.ref, 'refs/tags/sdk-v')"].sort());
    // A job or step without a condition of its own runs only after success; none sets one that says otherwise, and no
    // failure is let through.
    expect(ids.filter((id) => jobs[id]?.if !== undefined)).toEqual(['tag', 'build', 'publish']);
    expect(jobs.tag?.if).toBe(ready);
    for (const { id, s } of steps(w)) expect(s.if, `${id}: ${s.run ?? s.uses}`).toBeUndefined();
    expect(code('publish-sdk.yml')).not.toMatch(/continue-on-error|always\(\)|failure\(\)|cancelled\(\)/u);
    for (const id of ids.filter((x) => x !== 'gate')) for (const run of runs(id)) expect(run, id).not.toMatch(/\|\|\s*(true|:)/u);
  });

  it('refuses a wrong input, a tag that is not on develop or packages at another version before any long job', () => {
    expect(needs('tag')).toEqual(['gate']);
    for (const id of before.filter((x) => x !== 'gate' && x !== 'tag')) expect(needs(id), id).toEqual(['tag']);
    const tag = runs('tag').join('\n');
    // The whole line: without its `exit 1` the step would only print the error.
    expect(runs('tag')[1]?.trim()).toBe('git merge-base --is-ancestor "$GITHUB_SHA" origin/develop || { echo "::error::sdk-v$VERSION is not on develop: tag the deployed develop commit"; exit 1; }');
    expect(tag).not.toMatch(/pnpm/u);
  });

  it('runs the typecheck, the pack check and every package’s tests, a new package’s too, in the groups CI runs', () => {
    expect(runs('typecheck')).toEqual([INSTALL, 'pnpm -r typecheck']);
    expect(runs('pack-check')).toEqual([INSTALL, 'pnpm run pack:check']);
    expect(runs('tests')).toEqual([INSTALL, 'pnpm --filter @hana-id/web run gen:envs', TEST]);
    expect(jobs.tests?.steps?.at(-1)?.env).toEqual({ PACKAGES: '${{ matrix.packages }}' });
    expect(jobs.tests?.strategy?.['fail-fast']).toBe(false);
    expect(Object.keys(jobs.tests?.strategy?.matrix ?? {})).toEqual(['include']);
    const groups = jobs.tests?.strategy?.matrix?.include as Part[];
    expectEveryPackageInOneGroup(groups);
    // The same groups and commands as ci.yml: a package moved to another group there moves here too.
    const ts = load('ci.yml').jobs?.typescript;
    expect(groups).toEqual((ts?.strategy?.matrix?.include as Part[]).filter((p) => p.packages !== undefined));
    const ci = (ts?.steps ?? []).map((s) => s.run);
    for (const run of runs('tests')) expect(ci).toContain(run);
  });

  it('packs on a machine that has run no test: the install and the pack, nothing else', () => {
    // The whole script, so nothing can be added to it (a `git checkout` of another commit, say) or taken out (the count).
    expect(runs('build')).toEqual([INSTALL, PACK]);
  });

  it('sets nothing that changes how a command runs: no shell, folder or defaults, and only these environment values', () => {
    // Every key is listed, so a new one (`shell`, `defaults`, `container`, `continue-on-error`, …) fails here first.
    const beyond = (o: object, known: string[]) => Object.keys(o).filter((k) => !known.includes(k));
    expect(beyond(w, ['name', 'on', 'permissions', 'concurrency', 'jobs'])).toEqual([]);
    for (const [id, j] of Object.entries(jobs)) expect(beyond(j, ['name', 'needs', 'if', 'runs-on', 'timeout-minutes', 'environment', 'permissions', 'outputs', 'env', 'strategy', 'steps']), id).toEqual([]);
    for (const { id, s } of steps(w)) expect(beyond(s, ['name', 'id', 'uses', 'with', 'run', 'env']), `${id}: ${s.run ?? s.uses}`).toEqual([]);
    const VERSION = '${{ needs.gate.outputs.version }}';
    const DIST_TAG = '${{ inputs.dist_tag }}';
    expect(Object.fromEntries(Object.entries(jobs).filter(([, j]) => j.env !== undefined).map(([id, j]) => [id, j.env]))).toEqual({
      tag: { VERSION, DIST_TAG },
      publish: { VERSION, DIST_TAG, DRY_RUN: '${{ inputs.dry_run }}', NPM_ACCESS: 'public' },
    });
    expect(steps(w).filter(({ s }) => s.env !== undefined).map(({ id, s }) => [id, s.env])).toEqual([
      ['gate', { GH_TOKEN: '${{ github.token }}', REPO_NPM_TOKEN: '${{ secrets.NPM_TOKEN }}' }],
      ['tests', { PACKAGES: '${{ matrix.packages }}' }],
      ['publish', { SUMS: '${{ needs.build.outputs.sums }}' }],
    ]);
  });

  it('runs one publish at a time, never cancelled half-way, and as a dry run unless told otherwise', () => {
    expect((w as { concurrency?: unknown }).concurrency).toEqual({ group: 'publish-sdk', 'cancel-in-progress': false });
    const inputs = (w.on as { workflow_dispatch: { inputs: Record<string, Record<string, unknown>> } }).workflow_dispatch.inputs;
    expect(inputs.dry_run).toMatchObject({ type: 'boolean', required: true, default: true });
  });

  it('publishes the build job’s tarballs only: one upload, one download, the sums as that job’s output', () => {
    const using = (action: string) => steps(w).filter(({ s }) => s.uses?.startsWith(`actions/${action}@`)).map(({ id, s }) => [id, s.with?.name]);
    expect(using('upload-artifact')).toEqual([['build', 'sdk-tarballs']]);
    expect(using('download-artifact')).toEqual([['publish', 'sdk-tarballs']]);
    expect(jobs.build?.outputs).toEqual({ sums: '${{ steps.pack.outputs.sums }}' });
    const check = jobs.publish?.steps?.find((s) => s.env?.SUMS !== undefined);
    expect(check?.env?.SUMS).toBe('${{ needs.build.outputs.sums }}');
    expect(check?.run).toContain('sha256sum -c --strict -');
  });

  it('checks out the run’s own commit in every job, with no credentials left, and restores no cache', () => {
    for (const { id, s } of steps(w)) {
      if (s.uses?.startsWith('actions/checkout@')) {
        expect(s.with?.['persist-credentials'], id).toBe(false);
        expect(Object.keys(s.with ?? {}).filter((k) => !['persist-credentials', 'fetch-depth'].includes(k)), id).toEqual([]);
      }
      expect(s.uses ?? '', id).not.toMatch(/^actions\/cache|rust-cache/u);
      if (s.uses?.startsWith('pnpm/action-setup@')) expect(s.with, id).toBeUndefined();
      if (s.uses?.startsWith('actions/setup-node@') && id !== 'publish') expect(s.with, id).toEqual({ 'node-version': 22, cache: '' });
    }
  });
});
