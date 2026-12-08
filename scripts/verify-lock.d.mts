// Types of verify-lock.mjs (plain Node so verify.mjs needs nothing installed), for the tests.
export interface Holder {
  pid: number;
  cwd: string;
  label: string;
  since: string;
  token: string;
}
export type Acquired = { ok: true; release: () => void; waitedMs: number };
export type GaveUp = { ok: false; message: string; waitedMs: number };
export interface AcquireOptions {
  dir: string;
  cwd: string;
  label?: string;
  pid?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isAlive?: (pid: number) => boolean;
  log?: (line: string) => void;
  staleMs?: number;
  maxWaitMs?: number;
  pollMs?: number;
  noticeMs?: number;
  onExit?: boolean;
}
export const LOCK_FOLDER: string;
export const SKIP_ENV: string;
export const STALE_ENV: string;
export const WAIT_ENV: string;
export const DEFAULT_STALE_MIN: number;
export const DEFAULT_WAIT_MIN: number;
export const WAIT_EXIT_CODE: number;
export const POLL_MS: number;
export const NOTICE_MS: number;
export const TAKEOVER_STALE_MS: number;
export function lockDir(root: string): string | null;
export function skipRequested(env?: Record<string, string | undefined>): boolean;
export function lockLimits(env?: Record<string, string | undefined>): { staleMs: number; maxWaitMs: number };
export function pidAlive(pid: number): boolean;
export function describeHolder(h: Partial<Holder> | { unreadable: true } | null, now: number): string;
export function staleReason(h: Partial<Holder> | { unreadable: true } | null, o: { now: number; staleMs: number; isAlive: (pid: number) => boolean }): string | null;
export function acquireLock(o: AcquireOptions): Promise<Acquired | GaveUp>;
export function releaseOnExit(release: () => void, proc?: NodeJS.Process): () => void;
