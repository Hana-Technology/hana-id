// D1077: every statement in the API that keeps a vault share alive (a slide or a wake: the only ones that move
// `idle_until` or hand K_s back after it) carries the owner's floor condition (`notCutOffSql`, src/vault/floor-sql.ts).
// A new statement that slides a share without it fails here.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.ts$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(p);
  }
  return out;
}

describe('every slide or wake of a vault share carries the floor condition (D1077)', () => {
  it('the only code that sets a share\'s idle_until is advanceShare, whose slide and wake branch pushes notCutOffSql', () => {
    const src = join(repoRoot, 'apps/api/src');
    const setters: string[] = [];
    for (const file of sources(src)) {
      const text = readFileSync(file, 'utf8');
      const direct = [...text.matchAll(/UPDATE vault_shares SET([\s\S]*?)WHERE/gu)].some((m) => /\bidle_until\s*=/u.test(m[1]!));
      const built = /sets\.push\([^)]*idle_until\s*=/u.test(text) || /`idle_until = /u.test(text);
      if (direct || built) setters.push(relative(repoRoot, file));
    }
    expect(setters).toEqual(['apps/api/src/vault/shares.ts']);
    const shares = readFileSync(join(src, 'vault/shares.ts'), 'utf8');
    const start = shares.indexOf("if (update.kind === 'slide' || update.kind === 'wake')");
    const end = shares.indexOf("} else if (update.kind === 'revoke')");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(shares.slice(start, end)).toContain("where.push(notCutOffSql('?7'))");
  });

  it('the share row read by unlock, wake and touch carries the stored floor in its own statement (no extra round trip)', () => {
    const shares = readFileSync(join(repoRoot, 'apps/api/src/vault/shares.ts'), 'utf8');
    const getShare = shares.slice(shares.indexOf('export async function getShare('), shares.indexOf('export async function getShareBySessionPk'));
    expect(getShare).toContain('(SELECT floor_ms FROM sessions_floor WHERE signer = ?3) AS floor_ms');
    expect(getShare).toContain('(SELECT checked_at FROM sessions_floor WHERE signer = ?3) AS floor_checked_at');
    expect(getShare.match(/\.prepare\(/gu)).toHaveLength(1);
  });
});
