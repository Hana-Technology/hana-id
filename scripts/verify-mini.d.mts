// Types of verify-mini.mjs (plain Node, as verify.mjs is), for the tests.
import type { Stamp } from './verify-stamp.mjs';
export const HOST_ENV: string;
export const HOST_FILE: string;
export const DEFAULT_WAIT_MIN: number;
export const CLOCK_SKEW_MS: number;
export const PICK_UP_MS: number;
export const SSH_OPTIONS: readonly string[];
export function plain(text: unknown): string;
export function parseArgs(argv: string[]): { commit: string; wait: number; stop: boolean; help: boolean };
export function miniHost(o?: { env?: NodeJS.ProcessEnv; home?: string; read?: (path: string) => string }): string;
export function sshEnv(env?: NodeJS.ProcessEnv): Record<string, string | undefined>;
export function remoteCommand(runId: string, args: string[]): string;
export function sendCommand(runId: string, sha256: string): string;
export interface Sent {
  runId: string;
  commit: string;
  tree: string;
  sentAt: number;
}
export function acceptResult(result: unknown, sent: Sent & { now: number }): { record: Stamp & { ms: number } } | { refused: string };
export function readPending(path: string, o: { commit: string; tree: string; now: number }): Sent | null;
export function evidencePath(name: unknown, index: number): string;
export function shower(log: (line: string) => void): { data: (b: Buffer) => void; end: () => void };
export function main(
  argv: string[],
  deps?: { cwd?: string; env?: NodeJS.ProcessEnv; home?: string; log?: (line: string) => void; now?: () => number; ssh?: string; retryMs?: number; giveUpMs?: number; tmp?: string },
): Promise<number>;
