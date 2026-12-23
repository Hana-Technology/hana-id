// The SDK release steps in the deploy console: the SDK tag and the tarballs (docs/operations.md "Releasing the SDK
// packages", "Tarballs for a partner"). Both are runs of the console's one slot (./deploy.ts), started by ./release.ts.
//
//   - The tag `sdk-v<x>` goes on the deployed develop commit only, never on `next`: origin/develop here and on origin,
//     the env's newest deploy tag and the env's last full deploy record (passed, with its check of every piece) all
//     name the same commit; a COOP pass for that commit is noted after that deploy tag and is at most 24 hours old;
//     `<x>` is the one x.y.z version the four packages say at that commit; no `sdk-v<x>` exists here or on origin; the
//     checkout is clean; origin's push URL is the GitHub repository. The person types the env name or the code bound to
//     (tag, commit, deploy tag); every check runs again after the answer, and a changed code stops the run.
//   - The tag is annotated (`git tag -a`) and pushed with one fixed argv: an explicit refs/tags refspec, never --force
//     (a tag of that name on origin is refused, never moved), --no-follow-tags (no other local tag rides along). The
//     reads of origin go to the push URL that was checked. A failed push removes the local tag it made.
//   - The tarballs come from a tag whose commit is on origin/develop (or an env's deploy tag names it), built in a
//     temporary worktree detached at it (the person's checkout is never switched): install from the lockfile,
//     `pack:check`, then `pnpm pack` of the four, each a child with a fixed argv, no shell, stdin closed, its own
//     process group, a time limit and a minimal environment. They go with SHA256SUMS and PROVENANCE.json (the tag, its
//     commit and object, the sums) into a staging folder beside ~/Documents/hana-id-releases/sdk-<x>/, checked there,
//     then renamed into place. A folder this console built from the tag as it is now is rebuilt and compared: the same
//     sums leave it as it is, other sums are refused with both shown; any other folder is refused. The worktree is
//     removed afterwards, whatever happened.
import { createHash } from 'node:crypto';
import { chmodSync, constants as fsConstants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { type GitRun, type GitWrite, deployTagRe, gitWriteIn, remoteTags, tagPushArgv } from '@hana-id/scripts/lib/deploy-env.ts';
import { type OnEvent, runEvents } from '@hana-id/scripts/lib/run-record.ts';
import { SDK_PACKAGES } from '@hana-id/scripts/lib/pack-check.ts';
import { heldSdkVersionProblem, readSdkVersion } from '@hana-id/scripts/lib/sdk-version.ts';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import { type DeployTag, deployTags } from './git.ts';
import { type RunView, latestFullDeploy } from './runs.ts';
import { type CanaryExit, coopPassProblem, readCoopPass, spawnCanary } from './release.ts';

/** An SDK release tag's name. */
export const SDK_TAG_RE = /^sdk-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
/** The GitHub repository the SDK tag may be pushed to (origin's push URL must name it). */
export const GITHUB_REPO = 'Hana-Technology/hana-id';
/** Where the tarballs go: <this>/sdk-<version>/. */
export const RELEASES_DIR = join(homedir(), 'Documents', 'hana-id-releases');
export const SUMS_FILE = 'SHA256SUMS';

const HEX = /^[0-9a-f]{40,64}$/u;
const short = (c: string): string => c.slice(0, 7);

/** The push argv of an SDK tag: fixed, an explicit refs/tags refspec, never --force, --no-follow-tags (deploy-env.ts tagPushArgv). */
export function sdkTagPushArgv(tag: string): string[] {
  if (!SDK_TAG_RE.test(tag)) throw new Error(`not an SDK tag: ${tag}`);
  return tagPushArgv(tag);
}

/** Whether a push URL is the GitHub repository (https, scp-like ssh or ssh://; `.git` optional; the owner's case free). */
export function isRepoPushUrl(url: string, repo: string = GITHUB_REPO): boolean {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/u.exec(url.trim());
  return !!m && m[1]!.toLowerCase() === repo.toLowerCase();
}

/**
 * origin's one push URL when it is the repository's, else why not. `git remote get-url --push --all origin` expands
 * `pushurl`, `insteadOf` and `pushInsteadOf`, so a rewrite to anywhere else shows here; more than one push URL is
 * refused too. The reads of origin (ls-remote) then go to this URL. `allowed`: exact URLs (tests only).
 */
export function checkedPushUrl(git: GitRun, allowed?: readonly string[]): { url: string } | { problem: string } {
  const r = git(['remote', 'get-url', '--push', '--all', 'origin']);
  const urls = r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  if (!urls.length) return { problem: "origin's push URL can't be read (git remote get-url --push origin)" };
  const bad = urls.filter((u) => (allowed ? !allowed.includes(u) : !isRepoPushUrl(u)));
  // The URL is shown without any password in it.
  if (bad.length) return { problem: `origin pushes to ${bad.map((u) => u.replace(/(\/\/)[^/@\s]+@/gu, '$1')).join(', ')}, not github.com/${GITHUB_REPO}: fix the remote first` };
  if (urls.length > 1) return { problem: `origin has ${urls.length} push URLs: keep one` };
  return { url: urls[0]! };
}

/** Why origin's push URL isn't the repository's, or null (checkedPushUrl). */
export function pushUrlProblem(git: GitRun, allowed?: readonly string[]): string | null {
  const r = checkedPushUrl(git, allowed);
  return 'problem' in r ? r.problem : null;
}

const one = (git: GitRun, args: string[]): string | null => {
  const r = git(args);
  return r.status === 0 ? r.stdout.trim() : null;
};

/** A file at a commit (`git show <commit>:<path>`), or null. */
const showAt = (git: GitRun, commit: string) => (path: string): string | null => {
  const r = git(['show', `${commit}:${path}`]);
  return r.status === 0 ? r.stdout : null;
};

/** The remote's develop (`git ls-remote <push URL> refs/heads/develop`), or null; 'unreadable' when it can't be read. */
// The URL is already the push URL after git's rewrites (pushurl, pushInsteadOf, insteadOf). `git ls-remote <url>`
// applies `insteadOf` to it once more; a config where one rewritten URL matches another `insteadOf` would read a
// third place. The push itself goes through `origin` with the same rewrites, and the check after it (runSdkTag) reads
// the tag back from this same URL, so a read elsewhere fails loudly rather than passing.
function remoteDevelop(write: GitWrite, url: string): string | null | 'unreadable' {
  const r = write(['ls-remote', url, 'refs/heads/develop']);
  if (r.status !== 0) return 'unreadable';
  const m = /^([0-9a-f]{40,64})\s+refs\/heads\/develop$/mu.exec(r.output);
  return m ? m[1]! : null;
}

// ---- the SDK tag ----

export interface SdkTagPlan {
  env: string;
  version: string;
  tag: string;
  commit: string;
  /** The env's newest deploy tag (on `commit`). */
  deployTag: string;
  /** The COOP pass it relies on. */
  coopPassedAt: string;
  /** What the person types (or the env name): bound to the tag, the commit and the deploy tag. */
  code: string;
  /** origin's checked push URL (checkedPushUrl): where origin is read, before and after the push. */
  pushUrl: string;
}

export interface SdkDeps {
  /** Reads (default: git in this checkout). */
  git?: GitRun;
  /** Network and writes: ls-remote, tag, push, worktree (default gitWriteIn: never a prompt). */
  write?: GitWrite;
  /** The folder holding .secrets/ (default: the repository root). */
  secretsRoot?: string;
  /** Tests only: the held versions instead of HELD_SDK_VERSIONS. */
  heldVersions?: Readonly<Record<string, string>>;
  now?: () => number;
  /** Tests only: the exact push URLs allowed instead of the GitHub repository's. */
  pushUrls?: readonly string[];
}

/** The code typed to push: `<tag>-<6 hex>` from the tag, the commit, the env and its deploy tag. */
export function sdkTagCode(p: { env: string; tag: string; commit: string; deployTag: string }): string {
  return `${p.tag}-${createHash('sha256').update(JSON.stringify(['hana-id/sdk-tag/v1', p.env, p.tag, p.commit, p.deployTag])).digest('hex').slice(0, 6)}`;
}

/** Why the env's last full deploy record doesn't cover its newest deploy tag, or null; `tagOfRun`: the commit of the record's own deploy tag. */
function deployRefusal(env: string, tag0: DeployTag, run: RunView | null, tagOfRun: string | null): string | null {
  if (!run || run.status !== 'pass' || run.head !== tag0.commit || tagOfRun !== tag0.commit) {
    return `Not on the deployed commit: ${env}'s last deploy here ${!run ? 'has no record' : run.status !== 'pass' ? `did not pass (${run.status})` : run.head !== tag0.commit ? `was on ${run.head ? short(run.head) : 'no commit'}` : 'did not check every piece'}. Deploy, or run the checks again.`;
  }
  // A deploy without a recorded verify --full pass is not one an SDK release is cut from.
  if (run.flags.includes('--skip-verify-check')) return `${env}'s last deploy here ran with --skip-verify-check (no recorded verify --full pass). Deploy with the check first.`;
  return null;
}

/** Why the noted COOP pass doesn't count (for that commit, after that deploy tag, at most 24 hours old), or null. */
function coopRefusal(env: string, tag0: DeployTag, passRaw: unknown, now: number): string | null {
  const coop = coopPassProblem(passRaw, { env, commit: tag0.commit, now });
  if (coop !== null) return coop === 'Run the COOP check first.' ? coop : `Run the COOP check first: ${coop}.`;
  const passedAt = String((passRaw as { passedAt: string }).passedAt);
  if (!Number.isFinite(Date.parse(passedAt)) || !Number.isFinite(Date.parse(tag0.at)) || Date.parse(passedAt) < Date.parse(tag0.at)) return `Run the COOP check first: the last pass (${passedAt}) is from before the deploy tag ${tag0.name}.`;
  return null;
}

/** Every check before the SDK tag: the plan, or every reason it is refused. */
export function sdkTagPlan(env: string, deps: SdkDeps = {}): { plan: SdkTagPlan } | { refusals: string[] } {
  const git = deps.git ?? gitIn(repoRoot);
  const write = deps.write ?? gitWriteIn(repoRoot);
  const now = (deps.now ?? Date.now)();
  const refusals: string[] = [];
  const status = one(git, ['status', '--porcelain=v1', '--untracked-files=normal']);
  if (status !== '') refusals.push('The checkout has changes. Commit or stash them first.');
  const develop = one(git, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/develop^{commit}']);
  if (!develop || !HEX.test(develop)) return { refusals: [...refusals, 'No origin/develop here. Run git fetch origin.'] };
  const push = checkedPushUrl(git, deps.pushUrls);
  if ('problem' in push) refusals.push(`${push.problem}.`);
  const theirs = 'url' in push ? remoteDevelop(write, push.url) : 'unchecked';
  if (theirs === 'unreadable') refusals.push("origin can't be read (git ls-remote).");
  else if (theirs !== 'unchecked' && theirs !== develop) refusals.push(`origin/develop here (${short(develop)}) is not origin's develop (${theirs ? short(theirs) : 'none'}). Run git fetch origin.`);
  // The deployed commit: the env's newest deploy tag, its last full deploy record, origin/develop.
  const tag0 = deployTags(git, env, 1)[0];
  if (!tag0) return { refusals: [...refusals, `Not on the deployed commit: ${env} has no deploy tag here.`] };
  if (tag0.commit !== develop) refusals.push(`Not on the deployed commit: origin/develop is ${short(develop)}, ${env}'s newest deploy tag ${tag0.name} is on ${short(tag0.commit)}.`);
  const run = latestFullDeploy(env, { ...(deps.secretsRoot ? { root: deps.secretsRoot } : {}), now: () => now });
  const tagOfRun = run?.tag?.name && deployTagRe(env).test(run.tag.name) ? one(git, ['rev-parse', '--verify', '--quiet', `refs/tags/${run.tag.name}^{commit}`]) : null;
  const deployWhy = deployRefusal(env, tag0, run, tagOfRun);
  if (deployWhy) refusals.push(deployWhy);
  // A COOP pass for that commit, after that deploy tag, at most 24 hours old.
  const passRaw = readCoopPass(env, deps.secretsRoot);
  const coopWhy = coopRefusal(env, tag0, passRaw, now);
  const passedAt = coopWhy === null ? String((passRaw as { passedAt: string }).passedAt) : '';
  if (coopWhy) refusals.push(coopWhy);
  // The version at that commit.
  const v = readSdkVersion(showAt(git, tag0.commit));
  if ('problem' in v) return { refusals: [...refusals, `${v.problem}.`.replace(/\.\.$/u, '.')] };
  const tag = `sdk-v${v.version}`;
  // A held version is never tagged (HELD_SDK_VERSIONS).
  const held = heldSdkVersionProblem(v.version, deps.heldVersions);
  if (held) refusals.push(`${held}.`);
  if (one(git, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]) !== null) refusals.push(`\`${tag}\` exists already.`);
  else if ('url' in push) {
    const remote = remoteTags(write, push.url);
    if (remote === null) refusals.push("origin's tags can't be read (git ls-remote --tags).");
    else if (remote.has(tag)) refusals.push(`\`${tag}\` exists already (on origin; git fetch origin --tags).`);
  }
  if (refusals.length) return { refusals };
  const p = { env, tag, commit: tag0.commit, deployTag: tag0.name };
  return { plan: { ...p, version: v.version, coopPassedAt: passedAt, code: sdkTagCode(p), pushUrl: 'url' in push ? push.url : '' } };
}

/** The annotated tag's message. */
export function sdkTagMessage(p: SdkTagPlan): string {
  return [`SDK ${p.version}`, '', `The deployed develop commit: ${p.env} deploy tag ${p.deployTag}; COOP check passed ${p.coopPassedAt}.`, 'Tagged from the deploy console.'].join('\n');
}

/** How an SDK tag run ended, as the page shows it. */
export interface SdkTagResult {
  step: 'sdk-tag';
  outcome: 'pushed' | 'refused' | 'stopped' | 'failed';
  tag: string | null;
  commit: string | null;
  why: string | null;
}

/** What the controller gives an SDK step (./release.ts ReleaseRunContext, with the question). */
export interface SdkRunContext {
  log: (line: string) => void;
  onEvent: OnEvent;
  stopped: () => boolean;
  onAbort: (abort: (() => void) | null) => void;
  /** Asks the page; resolves with what was typed ('' for none, Stop, or the console stopping). */
  ask?: (question: string, about: { code: string; tag: string; commit: string }) => Promise<string>;
  onResult?: (r: SdkTagResult | TarballResult) => void;
}

export const SDK_EXIT = { ok: 0, refused: 1, failed: 1, stopped: 130, timeout: 124 } as const;

/** Tags the deployed develop commit `sdk-v<x>` and pushes the tag. Resolves with its exit code. */
export async function runSdkTag(env: string, ctx: SdkRunContext, deps: SdkDeps = {}): Promise<number> {
  const git = deps.git ?? gitIn(repoRoot);
  const write = deps.write ?? gitWriteIn(repoRoot);
  const ev = runEvents(ctx.onEvent, deps.now);
  ev.start({ type: 'run-started', command: 'sdk-tag', env, head: one(git, ['rev-parse', '--verify', 'HEAD']), flags: [] });
  const end = (outcome: SdkTagResult['outcome'], o: { tag?: string; commit?: string; why?: string } = {}): number => {
    ctx.onResult?.({ step: 'sdk-tag', outcome, tag: o.tag ?? null, commit: o.commit ?? null, why: o.why ?? null });
    const exit = outcome === 'pushed' ? SDK_EXIT.ok : SDK_EXIT[outcome];
    ev.end({ verdict: outcome === 'pushed' ? 'pass' : outcome === 'refused' ? 'refused' : outcome === 'stopped' ? 'stopped' : 'fail', exit, ...(o.why ? { why: o.why.slice(0, 300) } : {}) });
    return exit;
  };
  const check = (): SdkTagPlan | string => {
    const done = ev.step('checks', 'check', 'Checks');
    const r = sdkTagPlan(env, { ...deps, git, write });
    if ('refusals' in r) {
      for (const why of r.refusals) ctx.log(`REFUSED: ${why}`);
      done('fail', r.refusals[0]);
      return r.refusals[0]!;
    }
    done('pass');
    return r.plan;
  };
  if (ctx.stopped()) return end('stopped');
  const plan = check();
  if (typeof plan === 'string') return end('refused', { why: plan });
  ctx.log(`deploy console: ${plan.tag} on ${plan.commit} (${env}'s deploy tag ${plan.deployTag}; COOP check passed ${plan.coopPassedAt}).`);
  ev.emit({ type: 'waiting', for: 'confirm' });
  const answer = ctx.ask ? (await ctx.ask(`Pushes ${plan.tag} on ${short(plan.commit)}. Type ${plan.code} or ${env} to push.`, { code: plan.code, tag: plan.tag, commit: plan.commit })).trim() : '';
  if (ctx.stopped() || (answer !== plan.code && answer !== env)) {
    ctx.log('Not pushed: stopped. Nothing was tagged.');
    return end('stopped', { tag: plan.tag, commit: plan.commit, why: answer === '' ? 'no answer' : 'the answer was neither the code nor the env name' });
  }
  // Everything again: the question can wait, and the commit, the tags or the pass may have changed meanwhile.
  const again = check();
  if (typeof again === 'string') return end('refused', { tag: plan.tag, commit: plan.commit, why: again });
  if (again.code !== plan.code) {
    ctx.log('REFUSED: The plan changed. Read it again.');
    return end('refused', { tag: plan.tag, commit: plan.commit, why: 'The plan changed. Read it again.' });
  }
  const tagged = ev.step('tag', 'deploy', `git tag -a ${plan.tag}`);
  const made = write(['tag', '-a', plan.tag, plan.commit, '-m', sdkTagMessage(plan)]);
  if (made.status !== 0) {
    tagged('fail', `git tag failed (exit ${made.status})`);
    ctx.log(`FAILED: git tag -a ${plan.tag} failed (exit ${made.status}). Nothing was tagged or pushed.`);
    return end('failed', { tag: plan.tag, commit: plan.commit, why: `git tag failed (exit ${made.status})` });
  }
  tagged('pass');
  const pushing = ev.step('push', 'deploy', `git push origin ${plan.tag}`);
  const pushed = write(sdkTagPushArgv(plan.tag));
  if (pushed.status !== 0) {
    // The tag made here goes, so the next try isn't refused by it.
    const removed = write(['tag', '-d', plan.tag]).status === 0;
    pushing('fail', `git push failed (exit ${pushed.status})`);
    ctx.log(`FAILED: the push failed (exit ${pushed.status}). ${removed ? 'The tag made here is removed.' : `The tag made here is still here: git tag -d ${plan.tag}.`} git said:`);
    for (const l of pushed.output.replace(/(\/\/)[^/@\s]+@/gu, '$1').split('\n').map((x) => x.trim()).filter(Boolean).slice(-10)) ctx.log(`    ${l}`);
    ev.emit({ type: 'tag', tag: plan.tag, pushed: false, why: 'the push to origin failed' });
    return end('failed', { tag: plan.tag, commit: plan.commit, why: `git push failed (exit ${pushed.status})` });
  }
  // origin is read back at the checked URL: the tag must be there, on the commit.
  const back = remoteTags(write, plan.pushUrl);
  const there = back?.get(plan.tag) ?? null;
  if (there !== plan.commit) {
    const why = back === null ? "origin's tags can't be read after the push" : there === null ? `origin has no ${plan.tag} after the push` : `origin's ${plan.tag} is on ${short(there)}, not ${short(plan.commit)}`;
    pushing('fail', why);
    ctx.log(`FAILED: git said the push worked, but ${why}. Check origin's tags by hand (git ls-remote --tags origin) before anything uses ${plan.tag}.`);
    ev.emit({ type: 'tag', tag: plan.tag, pushed: false, why });
    return end('failed', { tag: plan.tag, commit: plan.commit, why: `Pushed, but ${why}.` });
  }
  pushing('pass');
  ev.emit({ type: 'tag', tag: plan.tag, pushed: true });
  ctx.log(`Pushed ${plan.tag} on ${short(plan.commit)}.`);
  return end('pushed', { tag: plan.tag, commit: plan.commit });
}

// ---- the tarballs ----

/** A tarball as the page shows it. */
export interface TarballFile {
  name: string;
  size: number;
  sha256: string;
}

/** What a release folder was built from (PROVENANCE.json beside the tarballs, written by this console only). */
export interface Provenance {
  format: typeof PROVENANCE_FORMAT;
  version: string;
  tag: string;
  /** The tag's commit. */
  commit: string;
  /** The annotated tag's own object id (a moved or re-made tag has another). */
  tagObject: string;
  files: TarballFile[];
  builtAt: string;
}
export const PROVENANCE_FILE = 'PROVENANCE.json';
export const PROVENANCE_FORMAT = 'hana-id/sdk-tarballs/v1';

/** How a tarball build ended, as the page shows it. */
export interface TarballResult {
  step: 'sdk-tarballs';
  outcome: 'built' | 'refused' | 'stopped' | 'failed' | 'timeout';
  folder: string | null;
  files: TarballFile[];
  /** The folder held these files already, and a rebuild from the tag gave the same sums: nothing was written. */
  already: boolean;
  /** A rebuild's sums differed from the folder's: the folder's (`files` holds the rebuild's). */
  existing?: TarballFile[];
  why: string | null;
}

/** The four tarballs' names for a version (`pnpm pack`: `@hana-id/core` → `hana-id-core-<v>.tgz`). */
export const tarballNames = (version: string): string[] => SDK_PACKAGES.map((p) => `${p.name.replace(/^@/u, '').replace('/', '-')}-${version}.tgz`);

/** SHA256SUMS' text (as `shasum -a 256` writes it), sorted by name. */
export const sumsText = (files: readonly TarballFile[]): string =>
  [...files]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((f) => `${f.sha256}  ${f.name}\n`)
    .join('');

/** SHA256SUMS' lines as name → sum, or null when a line is not `<64 hex>  <name>`. */
export function parseSums(text: string): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const m = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+)$/u.exec(line);
    if (!m || out.has(m[2]!)) return null;
    out.set(m[2]!, m[1]!);
  }
  return out;
}

const fileInfo = (dir: string, name: string): TarballFile => {
  const f = join(dir, name);
  return { name, size: statSync(f).size, sha256: createHash('sha256').update(readFileSync(f)).digest('hex') };
};

/** Whether two lists of tarballs have the same names and sums. */
export const sameSums = (a: readonly TarballFile[], b: readonly TarballFile[]): boolean => sumsText(a) === sumsText(b);

/** What a tag is now: its commit and its own object id. */
export interface TagNow {
  tag: string;
  commit: string;
  tagObject: string;
}

export type FolderState = { state: 'empty' } | { state: 'built'; files: TarballFile[]; provenance: Provenance } | { state: 'other'; why: string; foreign: boolean };

/**
 * What the release folder holds: nothing (or not there); `built`: exactly the four tarballs, SHA256SUMS and
 * PROVENANCE.json, every sum right, the provenance naming the same files and sums (and, given `expect`, the same tag,
 * commit and tag object); or something else (why; `foreign`: no PROVENANCE.json, so not built by this console). A
 * link anywhere in it is refused.
 */
export function folderState(folder: string, version: string, expect?: TagNow): FolderState {
  let st;
  try {
    st = lstatSync(folder);
  } catch {
    return { state: 'empty' };
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return { state: 'other', why: `${folder} is not a folder`, foreign: true };
  const names = readdirSync(folder).sort();
  if (!names.length) return { state: 'empty' };
  if (!names.includes(PROVENANCE_FILE)) return { state: 'other', why: `A folder exists, not built by this console (${folder}, no ${PROVENANCE_FILE}): move it away`, foreign: true };
  const want = [...tarballNames(version), SUMS_FILE, PROVENANCE_FILE].sort();
  if (names.join('\n') !== want.join('\n')) return { state: 'other', why: `${folder} has other files already (${names.slice(0, 6).join(', ')}${names.length > 6 ? ', …' : ''}): move it away`, foreign: false };
  for (const n of names) if (!lstatSync(join(folder, n)).isFile()) return { state: 'other', why: `${join(folder, n)} is not a plain file: move the folder away`, foreign: false };
  const sums = parseSums(readFileSync(join(folder, SUMS_FILE), 'utf8'));
  if (!sums || sums.size !== 4) return { state: 'other', why: `${join(folder, SUMS_FILE)} is not four sums: move the folder away`, foreign: false };
  const files = tarballNames(version).map((n) => fileInfo(folder, n));
  for (const f of files) if (sums.get(f.name) !== f.sha256) return { state: 'other', why: `${f.name} doesn't match its sum in ${SUMS_FILE}: move the folder away`, foreign: false };
  let p: Provenance;
  try {
    p = JSON.parse(readFileSync(join(folder, PROVENANCE_FILE), 'utf8')) as Provenance;
  } catch {
    return { state: 'other', why: `${join(folder, PROVENANCE_FILE)} is not JSON: move the folder away`, foreign: false };
  }
  const entryOk = (e: unknown): boolean => !!e && typeof e === 'object' && typeof (e as TarballFile).name === 'string' && typeof (e as TarballFile).sha256 === 'string' && typeof (e as TarballFile).size === 'number';
  if (!p || typeof p !== 'object' || p.format !== PROVENANCE_FORMAT || p.version !== version || !Array.isArray(p.files) || !p.files.every(entryOk) || typeof p.tag !== 'string' || typeof p.commit !== 'string' || typeof p.tagObject !== 'string' || !sameSums(p.files, files)) return { state: 'other', why: `${PROVENANCE_FILE} doesn't name these files and sums: move the folder away`, foreign: false };
  if (expect && (p.tag !== expect.tag || p.commit !== expect.commit || p.tagObject !== expect.tagObject)) return { state: 'other', why: `The folder was built from ${String(p.tag)} at ${String(p.commit).slice(0, 7)} (tag object ${String(p.tagObject).slice(0, 7)}), not ${expect.tag} as it is now (${short(expect.commit)}, ${short(expect.tagObject)}): move it away`, foreign: false };
  return { state: 'built', files, provenance: p };
}

/** The variables the pack steps get from the console's environment, when set: what corepack, pnpm and npm need. */
export const PACK_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'COREPACK_HOME', 'PNPM_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'] as const;

/**
 * The pack steps' environment: PACK_ENV_KEYS only, and no prompt. That keeps NODE_OPTIONS and the console's token and
 * cloud variables out; the steps still run as you, with your HOME, so npm and git read your own config files there
 * (~/.npmrc included), as in a terminal.
 */
export function packEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of PACK_ENV_KEYS) if (typeof base[k] === 'string') out[k] = base[k];
  out.COREPACK_ENABLE_DOWNLOAD_PROMPT = '0';
  return out;
}

/** Each step's time limit. */
export const PACK_LIMITS_MS = { install: 10 * 60_000, packCheck: 15 * 60_000, pack: 5 * 60_000 } as const;

export interface TarballDeps extends SdkDeps {
  /** The pnpm command (default `corepack pnpm`). */
  pnpm?: readonly string[];
  /** Where sdk-<version>/ goes (default RELEASES_DIR). */
  releasesDir?: string;
  /** Where the temporary worktree goes (default the system temp folder). */
  tmpRoot?: string;
  spawn?: typeof spawnCanary;
  /** The environment the steps' is picked from (default process.env). */
  env?: NodeJS.ProcessEnv;
  limitsMs?: Partial<Record<keyof typeof PACK_LIMITS_MS, number>>;
  graceMs?: number;
}

/**
 * Builds the four tarballs from the SDK tag, with SHA256SUMS and PROVENANCE.json, into the release folder (via a staging
 * folder beside it, renamed into place once checked). A folder this console built from the same tag is rebuilt into
 * the temporary folder and its sums compared. Resolves with its exit code.
 */
export async function runSdkTarballs(env: string, ctx: SdkRunContext, deps: TarballDeps = {}): Promise<number> {
  const git = deps.git ?? gitIn(repoRoot);
  const write = deps.write ?? gitWriteIn(repoRoot);
  const ev = runEvents(ctx.onEvent, deps.now);
  ev.start({ type: 'run-started', command: 'sdk-tarballs', env, head: one(git, ['rev-parse', '--verify', 'HEAD']), flags: [] });
  const end = (outcome: TarballResult['outcome'], o: { folder?: string; files?: TarballFile[]; already?: boolean; existing?: TarballFile[]; why?: string } = {}): number => {
    ctx.onResult?.({ step: 'sdk-tarballs', outcome, folder: o.folder ?? null, files: o.files ?? [], already: o.already ?? false, ...(o.existing ? { existing: o.existing } : {}), why: o.why ?? null });
    const exit = outcome === 'built' ? SDK_EXIT.ok : SDK_EXIT[outcome];
    ev.end({ verdict: outcome === 'built' ? 'pass' : outcome === 'refused' ? 'refused' : outcome === 'stopped' ? 'stopped' : 'fail', exit, ...(o.why ? { why: o.why.slice(0, 300) } : {}) });
    return exit;
  };
  const refuse = (why: string, folder?: string): number => {
    ctx.log(`REFUSED: ${why}`);
    return end('refused', { why, ...(folder ? { folder } : {}) });
  };
  if (ctx.stopped()) return end('stopped');
  const checks = ev.step('checks', 'check', 'Checks');
  const fail = (short: string, why: string, folder?: string): number => {
    checks('fail', short);
    return refuse(why, folder);
  };
  // The version origin/develop's packages say; its tag must exist here and on origin, on the same commit.
  const develop = one(git, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/develop^{commit}']);
  if (!develop || !HEX.test(develop)) return fail('no origin/develop', 'No origin/develop here. Run git fetch origin.');
  const v = readSdkVersion(showAt(git, develop));
  if ('problem' in v) return fail(v.problem, `${v.problem}.`);
  // A held version is never packed, even if its tag was made by hand (HELD_SDK_VERSIONS).
  const held = heldSdkVersionProblem(v.version, deps.heldVersions);
  if (held) return fail('held version', `${held}.`);
  const tag = `sdk-v${v.version}`;
  const commit = one(git, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  const tagObject = one(git, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  if (!commit || !HEX.test(commit) || !tagObject || !HEX.test(tagObject)) return fail(`no ${tag}`, `No \`${tag}\` here. Tag it first.`);
  // Only a released commit: on develop (or before it), and one this env was deployed from.
  const onDevelop = git(['merge-base', '--is-ancestor', commit, develop]).status === 0;
  const deployed = deployTags(git, env, 30).some((t) => t.commit === commit);
  if (!onDevelop || !deployed) return fail('not a released commit', `\`${tag}\` is on ${short(commit)}, which ${!onDevelop ? 'is not on origin/develop' : `no ${env} deploy tag names`}. Check the tag first.`);
  const push = checkedPushUrl(git, deps.pushUrls);
  if ('problem' in push) return fail('push URL', `${push.problem}.`);
  const theirs = remoteDevelop(write, push.url);
  if (theirs !== develop) return fail('origin/develop', theirs === 'unreadable' ? "origin can't be read (git ls-remote)." : `origin/develop here (${short(develop)}) is not origin's develop (${theirs ? short(theirs) : 'none'}). Run git fetch origin.`);
  const remote = remoteTags(write, push.url);
  if (remote === null || remote.get(tag) !== commit) return fail(`${tag} not on origin`, remote === null ? "origin's tags can't be read (git ls-remote --tags)." : remote.has(tag) ? `\`${tag}\` on origin is on another commit than here. Check the tags first.` : `\`${tag}\` is not on origin. Push it first.`);
  const atTag = readSdkVersion(showAt(git, commit));
  if ('problem' in atTag || atTag.version !== v.version) return fail('version at the tag', `The packages at \`${tag}\` don't say ${v.version}.`);
  const releases = deps.releasesDir ?? RELEASES_DIR;
  const folder = join(releases, `sdk-${v.version}`);
  const now: TagNow = { tag, commit, tagObject };
  const there = folderState(folder, v.version, now);
  if (there.state === 'other') return fail('the folder', `${there.why}.`, folder);
  checks('pass');
  ctx.log(`deploy console: the ${v.version} tarballs from ${tag} (${short(commit)}), in a temporary worktree${there.state === 'built' ? `, to compare with ${folder}` : `, into ${folder}`}.`);
  const tmp = mkdtempSync(join(deps.tmpRoot ?? tmpdir(), 'hana-sdk-pack-'));
  const wt = join(tmp, 'wt');
  const out = join(tmp, 'out');
  mkdirSync(out);
  const pnpm = deps.pnpm ?? ['corepack', 'pnpm'];
  const childEnv = packEnv(deps.env ?? process.env);
  const limits = { ...PACK_LIMITS_MS, ...deps.limitsMs };
  let staging: string | null = null;
  try {
    const added = ev.step('worktree', 'prep', 'Temporary worktree');
    const add = write(['worktree', 'add', '--detach', wt, commit]);
    if (add.status !== 0) {
      added('fail', `git worktree add failed (exit ${add.status})`);
      ctx.log(`FAILED: git worktree add failed (exit ${add.status}).`);
      return end('failed', { folder, why: 'git worktree add failed' });
    }
    added('pass');
    const steps: { id: string; title: string; argv: string[]; cwd: string; limit: number }[] = [
      { id: 'install', title: 'pnpm install --frozen-lockfile', argv: [...pnpm, 'install', '--frozen-lockfile'], cwd: wt, limit: limits.install },
      { id: 'pack-check', title: 'pnpm run pack:check', argv: [...pnpm, 'run', 'pack:check'], cwd: wt, limit: limits.packCheck },
      ...SDK_PACKAGES.map((p) => ({ id: `pack-${p.dir.split('/').at(-1)!}`, title: `pnpm pack ${p.name}`, argv: [...pnpm, 'pack', '--pack-destination', out], cwd: join(wt, p.dir), limit: limits.pack })),
    ];
    for (const s of steps) {
      if (ctx.stopped()) {
        ctx.log('Stopped. Nothing was written to the folder.');
        return end('stopped', { folder });
      }
      ctx.log(`deploy console: ${s.title}`);
      const done = ev.step(s.id, 'build', s.title);
      const r: CanaryExit = await (deps.spawn ?? spawnCanary)(s.argv, { log: ctx.log, onAbort: ctx.onAbort, limitMs: s.limit, cwd: s.cwd, env: childEnv, ...(deps.graceMs !== undefined ? { graceMs: deps.graceMs } : {}) });
      if (r.code !== 0 || r.stopped || r.timedOut) {
        const why = r.stopped ? 'stopped' : r.timedOut ? `took over ${Math.round(s.limit / 60_000)} min` : r.error ? `didn't start (${r.error})` : `exit ${r.code ?? 'by a signal'}`;
        done('fail', why);
        ctx.log(`${r.stopped ? 'Stopped' : 'FAILED'}: ${s.title}: ${why}. Nothing was written to the folder.`);
        return end(r.stopped ? 'stopped' : r.timedOut ? 'timeout' : 'failed', { folder, why: `${s.title}: ${why}` });
      }
      done('pass');
    }
    // Exactly the four tarballs.
    const written = ev.step('write', 'build', `Write ${SUMS_FILE}`);
    const names = tarballNames(v.version);
    const got = readdirSync(out).sort();
    if (got.join('\n') !== [...names].sort().join('\n')) {
      written('fail', 'unexpected files');
      ctx.log(`FAILED: pnpm pack wrote ${got.join(', ') || 'nothing'}, not ${names.join(', ')}.`);
      return end('failed', { folder, why: 'pnpm pack wrote other files' });
    }
    const files = names.map((n) => fileInfo(out, n));
    // A folder built here before: the rebuild must give the same sums, or nothing is trusted.
    if (there.state === 'built') {
      // The folder as it is now (it may have changed while the build ran), not as it was before.
      const fresh = folderState(folder, v.version, now);
      if (fresh.state !== 'built') {
        written('fail', 'the folder changed');
        return refuse(`${folder} changed while it ran${fresh.state === 'other' ? ` (${fresh.why})` : ''}. Nothing was changed.`, folder);
      }
      if (sameSums(files, fresh.files)) {
        written('pass');
        confirmed.set(folder, confirmKey(fresh.files, now));
        ctx.log(`Built already: ${folder}. A rebuild from ${tag} gives the same sums.`);
        return end('built', { folder, files: fresh.files, already: true });
      }
      written('fail', 'the sums differ');
      ctx.log(`REFUSED: A rebuild from ${tag} gives other sums than ${folder}. Nothing was changed. The folder's:`);
      for (const f of fresh.files) ctx.log(`  ${f.sha256}  ${f.name}`);
      ctx.log('The rebuild\'s:');
      for (const f of files) ctx.log(`  ${f.sha256}  ${f.name}`);
      return end('refused', { folder, files, existing: fresh.files, why: `A rebuild from ${tag} gives other sums than the folder's. Move the folder away and build again.` });
    }
    // A staging folder beside the release folder, checked, then renamed into place: never a half-filled folder.
    mkdirSync(releases, { recursive: true, mode: 0o755 });
    staging = mkdtempSync(join(releases, `.sdk-${v.version}-staging-`));
    for (const f of files) copyFileSync(join(out, f.name), join(staging, f.name), fsConstants.COPYFILE_EXCL);
    writeFileSync(join(staging, SUMS_FILE), sumsText(files), { flag: 'wx', mode: 0o644 });
    const provenance: Provenance = { format: PROVENANCE_FORMAT, version: v.version, tag, commit, tagObject, files, builtAt: new Date((deps.now ?? Date.now)()).toISOString() };
    writeFileSync(join(staging, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
    // The check a partner runs (shasum -a 256 -c SHA256SUMS), on the files where they now are.
    const check = folderState(staging, v.version, now);
    if (check.state !== 'built' || !sameSums(check.files, files)) {
      written('fail', 'the sums do not match');
      ctx.log(`FAILED: ${SUMS_FILE} doesn't match the files written. Nothing was put in ${folder}.`);
      return end('failed', { folder, why: `${SUMS_FILE} doesn't match` });
    }
    chmodSync(staging, 0o755);
    // The leaf only now: an empty one is replaced, anything else there makes the rename fail.
    if (folderState(folder, v.version).state === 'empty') {
      try {
        rmdirSync(folder);
      } catch {
        // not there
      }
    }
    try {
      renameSync(staging, folder);
    } catch (e) {
      written('fail', 'the folder appeared');
      return refuse(`${folder} appeared while it ran (${(e as NodeJS.ErrnoException).code ?? 'rename failed'}). Nothing was put there.`, folder);
    }
    staging = null;
    confirmed.set(folder, confirmKey(check.files, now));
    written('pass');
    ctx.log(`Built: ${folder}`);
    for (const f of check.files) ctx.log(`  ${f.sha256}  ${f.name}`);
    return end('built', { folder, files: check.files });
  } catch (e) {
    ctx.log(`FAILED: ${(e as Error).message}`);
    return end('failed', { folder, why: (e as Error).message.slice(0, 300) });
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
    removeWorktree(write, wt, tmp, ctx.log);
  }
}

/** Removes the temporary worktree and its folder (git worktree remove --force, then prune); never throws. */
export function removeWorktree(write: GitWrite, wt: string, tmp: string, log: (l: string) => void): void {
  try {
    write(['worktree', 'remove', '--force', wt]);
  } catch {
    // its folder goes below anyway
  }
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    log(`deploy console: the temporary folder ${tmp} could not be removed: ${(e as Error).message}`);
  }
  try {
    write(['worktree', 'prune']);
  } catch {
    // pruned next time
  }
}

export interface SdkView {
  /** The version the env's deployed commit (its newest deploy tag) says, or null. */
  version: string | null;
  /** The commit the SDK tag would go on (the one sdkTagPlan takes), or null when the run would refuse, as far as this machine's files and tags say (no fetch: develop and origin's tags are checked by the run). */
  commit: string | null;
  problem: string | null;
  folder: string | null;
  /** The release folder's tarballs, when this console built them from the tag as it is now; else none. */
  files: TarballFile[];
  /**
   * What the folder's PROVENANCE.json says it was built from; `confirmed` once a build or rebuild in this console's
   * session gave these sums from the tag as it is now (until then it is only what the folder says).
   */
  builtFrom: { tag: string; commit: string; builtAt: string; confirmed: boolean } | null;
}

/** The folders whose sums a build in this console's session gave, from the tag as it was (folder → confirmKey). */
const confirmed = new Map<string, string>();
const confirmKey = (files: readonly TarballFile[], t: TagNow): string => JSON.stringify([t.tag, t.commit, t.tagObject, sumsText(files)]);

/** The page's view of the SDK: the deployed commit's version, and the release folder when this console built it from the tag. */
export function sdkView(o: { env: string; git?: GitRun; releasesDir?: string; secretsRoot?: string; now?: () => number }): SdkView {
  const git = o.git ?? gitIn(repoRoot);
  const tag0 = deployTags(git, o.env, 1)[0];
  if (!tag0) return { version: null, commit: null, problem: `${o.env} has no deploy tag here.`, folder: null, files: [], builtFrom: null };
  if (versionCache?.commit !== tag0.commit) versionCache = { commit: tag0.commit, v: readSdkVersion(showAt(git, tag0.commit)) };
  const v = versionCache.v;
  if ('problem' in v) return { version: null, commit: null, problem: `${v.problem}.`, folder: null, files: [], builtFrom: null };
  const folder = join(o.releasesDir ?? RELEASES_DIR, `sdk-${v.version}`);
  const tag = `sdk-v${v.version}`;
  const commit = one(git, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
  const tagRead = git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  const tagObject = tagRead.status === 0 ? tagRead.stdout.trim() : null;
  let files: TarballFile[] = [];
  let builtFrom: SdkView['builtFrom'] = null;
  try {
    // The page asks often: the folder is read again only when its files change.
    const key = JSON.stringify([folder, commit, tagObject, readdirSync(folder).sort().map((n) => {
      const st = lstatSync(join(folder, n));
      return [n, st.size, st.mtimeMs];
    })]);
    if (viewCache?.key !== key) {
      const s = commit && tagObject ? folderState(folder, v.version, { tag, commit, tagObject }) : null;
      viewCache = { key, files: s?.state === 'built' ? s.files : [], builtFrom: s?.state === 'built' ? { tag, commit: commit!, builtAt: String(s.provenance.builtAt), confirmed: false } : null };
    }
    files = viewCache.files;
    const t = commit && tagObject ? { tag, commit, tagObject } : null;
    builtFrom = viewCache.builtFrom && t ? { ...viewCache.builtFrom, confirmed: confirmed.get(folder) === confirmKey(files, t) } : null;
  } catch {
    files = [];
  }
  /** What sdkTagPlan checks that is known here without another git call; git's 1 is "no such tag", anything else a failed read. */
  const wouldTag = (): boolean => {
    if (tagRead.status !== 1 || heldSdkVersionProblem(v.version)) return false;
    const now = (o.now ?? Date.now)();
    if (coopRefusal(o.env, tag0, readCoopPass(o.env, o.secretsRoot), now)) return false;
    const run = latestFullDeploy(o.env, { ...(o.secretsRoot ? { root: o.secretsRoot } : {}), now: () => now });
    return !deployRefusal(o.env, tag0, run, run?.tag?.name && deployTagRe(o.env).test(run.tag.name) ? tag0.commit : null);
  };
  return { version: v.version, commit: wouldTag() ? tag0.commit : null, problem: null, folder, files, builtFrom };
}
let viewCache: { key: string; files: TarballFile[]; builtFrom: SdkView['builtFrom'] } | undefined;
let versionCache: { commit: string; v: ReturnType<typeof readSdkVersion> } | undefined;
