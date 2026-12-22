// The cool-down between runs (plan section 6): the runner writes the time of its last start and refuses to start
// again within the budget file's minutes, unless --force (which the report notes).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type CooldownAnswer = { ok: true; forced: boolean } | { ok: false; waitMs: number; lastStartMs: number };

export function readLastStart(path: string): number | null {
  try {
    const v = (JSON.parse(readFileSync(path, 'utf8')) as { lastStartMs?: unknown }).lastStartMs;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** May a run start at `nowMs`? A last start in the future (a clock moved back) counts as just now. */
export function cooldownCheck(lastStartMs: number | null, nowMs: number, minutes: number, force: boolean): CooldownAnswer {
  if (lastStartMs === null) return { ok: true, forced: false };
  const waitMs = Math.max(0, Math.min(lastStartMs, nowMs) + minutes * 60_000 - nowMs);
  if (waitMs === 0) return { ok: true, forced: false };
  return force ? { ok: true, forced: true } : { ok: false, waitMs, lastStartMs };
}

export function markStart(path: string, nowMs: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ lastStartMs: nowMs })}\n`);
}
