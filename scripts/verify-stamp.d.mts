// Types of verify-stamp.mjs (plain Node so verify.mjs needs nothing installed), for deploy-env.ts and the tests.
export type Git = (args: string[]) => { status: number; stdout: string };
export interface CheckoutState {
  head: string;
  tree: string;
  clean: boolean;
  dir: string;
}
export interface Stamp {
  commit: string;
  tree: string;
  finishedAt: string;
  ms: number | null;
  /** The steps that run skipped, as "<title>: <why>" (a missing toolchain, no change of theirs). */
  skipped: string[];
  /** How many verify runs the pass was assembled from (1: one clean run; more after --resume, D985). */
  runs: number;
  /** When the oldest of its steps' passes started (the stamp's age counts from it); finishedAt for an older stamp. */
  oldestPassAt: string;
  /** The tests that passed only on their one retry, as "<step>: <test>" (D985). */
  flaky: string[];
  /** What failed in the earlier runs of an assembled pass, passed on resume, as "<step>: <test>" (D985). */
  earlierFailures: string[];
}
/** A step's pass kept for --resume (D985). */
export interface Part {
  fingerprint: string;
  startedAt: string;
  finishedAt: string;
  /** The run it came from. */
  run: string;
  flaky: string[];
}
export interface Parts {
  kind: 'verify --full parts';
  version: number;
  tree: string;
  commit: string;
  checkout: string;
  tools: string;
  settings: string;
  /** The environment variables counted (names only). */
  settingNames: string[];
  steps: Record<string, Part>;
  failures: Failure[];
}
/** A failed (or stopped) step of a --full run kept for --resume (D985). */
export interface Failure {
  step: string;
  title: string;
  run: string;
  tests: string[];
  log: string | null;
  evidence: string | null;
  /** Why it refuses a resume (a never-retried test failed, or failures not all named), or null. */
  refuses: string | null;
}
export const STAMP_FOLDER: string;
export const STAMP_MAX_AGE_MS: number;
export function gitIn(cwd: string): Git;
export function checkoutState(git: Git, cwd: string): CheckoutState | null;
export function stampFile(dir: string, tree: string): string;
export function stampRefusal(o: { mode: string; ok: boolean; before: CheckoutState | null; after: CheckoutState | null }): string | null;
export function writeStamp(
  dir: string,
  s: { commit: string; tree: string; finishedAt: string; ms: number; skipped?: string[]; runs?: number; oldestPassAt?: string | null; flaky?: string[]; earlierFailures?: string[]; ranOn?: string | null },
): string;
export function readStamp(dir: string, tree: string): Stamp | null;
/** A stamp as an older verify wrote it may lack runs, oldestPassAt, flaky and earlierFailures (readStamp fills them in). */
type StampLike = Omit<Stamp, 'runs' | 'oldestPassAt' | 'flaky' | 'earlierFailures'> & Partial<Pick<Stamp, 'runs' | 'oldestPassAt' | 'flaky' | 'earlierFailures'>>;
export function stampProblem(stamp: StampLike | null, o: { tree: string; now: number; maxAgeMs?: number }): string | null;
export const PARTS_MAX_AGE_MS: number;
export const NEVER_CARRIED: readonly string[];
export const PARTS_VERSION: number;
export function partsFile(dir: string, tree: string): string;
export function newParts(o: { tree: string; commit: string; checkout: string; tools: string; settings: string; settingNames?: string[] }): Parts;
export function writeParts(dir: string, parts: Parts): string;
export function readParts(dir: string, tree: string): Parts | null;
export function carryOver(
  parts: Parts | null,
  o: { tree: string; commit: string; checkout: string; tools: string; settings: string; settingNames?: string[]; steps: { id: string; fingerprint: string }[]; now: number; maxAgeMs?: number },
): { refused: string | null; carried: Map<string, Part>; dropped: { id: string; why: string }[] };
export function failureLines(failures: Pick<Failure, 'title' | 'tests' | 'log'>[]): string[];
export function failuresRefusal(failures: Pick<Failure, 'title' | 'refuses'>[]): string | null;
export function assembled(
  parts: { run: string; startedAt: string; finishedAt: string; flaky?: string[] }[],
  o: { now: number; maxAgeMs?: number },
): { runs: number; oldestPassAt: string; flaky: string[]; problem: string | null };
/** A routine pass (`pnpm verify`, `--quick`) of a tree. */
export interface RoutinePass {
  mode: 'quick' | 'default';
  tree: string;
  commit: string;
  /** The real path of the checkout it ran in; null in a record that has none (it counts nowhere). */
  checkout: string | null;
  finishedAt: string;
  plan: string;
  steps: string[];
  flaky: Record<string, string[]>;
}
export const PASS_MODES: readonly ['quick', 'default'];
export const PASS_MAX_AGE_MS: number;
export function passFile(dir: string, mode: string, tree: string): string;
export function writePass(dir: string, p: { mode: string; tree: string; commit: string; finishedAt: string; plan: string; steps: string[]; flaky?: Record<string, string[]>; checkout: string }): string;
export function readPass(dir: string, mode: string, tree: string): RoutinePass | null;
export function passProblem(pass: RoutinePass | null, o: { mode: string; tree: string; plan: string; steps: string[]; now: number; checkout: string; maxAgeMs?: number }): string | null;
