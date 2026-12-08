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
  steps: Record<string, Part>;
}
export const STAMP_FOLDER: string;
export const STAMP_MAX_AGE_MS: number;
export function gitIn(cwd: string): Git;
export function checkoutState(git: Git, cwd: string): CheckoutState | null;
export function stampFile(dir: string, tree: string): string;
export function stampRefusal(o: { mode: string; ok: boolean; before: CheckoutState | null; after: CheckoutState | null }): string | null;
export function writeStamp(dir: string, s: { commit: string; tree: string; finishedAt: string; ms: number; skipped?: string[]; runs?: number; oldestPassAt?: string | null; flaky?: string[] }): string;
export function readStamp(dir: string, tree: string): Stamp | null;
/** A stamp as an older verify wrote it may lack runs, oldestPassAt and flaky (readStamp fills them in). */
export function stampProblem(stamp: (Omit<Stamp, 'runs' | 'oldestPassAt' | 'flaky'> & Partial<Pick<Stamp, 'runs' | 'oldestPassAt' | 'flaky'>>) | null, o: { tree: string; now: number; maxAgeMs?: number }): string | null;
export const PARTS_MAX_AGE_MS: number;
export const NEVER_CARRIED: readonly string[];
export const PARTS_VERSION: number;
export function partsFile(dir: string, tree: string): string;
export function newParts(o: { tree: string; commit: string; checkout: string; tools: string }): Parts;
export function writeParts(dir: string, parts: Parts): string;
export function readParts(dir: string, tree: string): Parts | null;
export function carryOver(
  parts: Parts | null,
  o: { tree: string; checkout: string; tools: string; steps: { id: string; fingerprint: string }[]; now: number; maxAgeMs?: number },
): { refused: string | null; carried: Map<string, Part>; dropped: { id: string; why: string }[] };
export function assembled(
  parts: { run: string; startedAt: string; finishedAt: string; flaky?: string[] }[],
  o: { now: number; maxAgeMs?: number },
): { runs: number; oldestPassAt: string; flaky: string[]; problem: string | null };
