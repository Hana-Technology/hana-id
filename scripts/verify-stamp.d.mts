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
}
export const STAMP_FOLDER: string;
export const STAMP_MAX_AGE_MS: number;
export function gitIn(cwd: string): Git;
export function checkoutState(git: Git, cwd: string): CheckoutState | null;
export function stampFile(dir: string, tree: string): string;
export function stampRefusal(o: { mode: string; ok: boolean; before: CheckoutState | null; after: CheckoutState | null }): string | null;
export function writeStamp(dir: string, s: { commit: string; tree: string; finishedAt: string; ms: number; skipped?: string[] }): string;
export function readStamp(dir: string, tree: string): Stamp | null;
export function stampProblem(stamp: Stamp | null, o: { tree: string; now: number; maxAgeMs?: number }): string | null;
