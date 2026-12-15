// D1008: every statement in the API that gives a vault share its revoke time also blanks its wrapped key
// (`BLANK_SHARE`, src/vault/shares.ts). A new revoke path that forgets it fails here.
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

describe('revoking a vault share blanks its wrapped key (D1008)', () => {
  it('every `UPDATE vault_shares SET … revoked_at = …` in apps/api/src carries BLANK_SHARE', () => {
    const src = join(repoRoot, 'apps/api/src');
    const found: string[] = [];
    const missing: string[] = [];
    for (const file of sources(src)) {
      const text = readFileSync(file, 'utf8');
      // Each statement: from its UPDATE to its WHERE.
      for (const m of text.matchAll(/UPDATE vault_shares SET([\s\S]*?)WHERE/gu)) {
        if (!/\brevoked_at\s*=/u.test(m[1]!)) continue;
        const at = `${relative(repoRoot, file)}:${text.slice(0, m.index).split('\n').length}`;
        found.push(at);
        if (!m[1]!.includes('${BLANK_SHARE}')) missing.push(at);
      }
      // `advanceShare` builds its SET list: the revoke branch pushes both together.
      for (const m of text.matchAll(/sets\.push\(([^)]*revoked_at[^)]*)\)/gu)) {
        const at = `${relative(repoRoot, file)}:${text.slice(0, m.index).split('\n').length}`;
        found.push(at);
        if (!m[1]!.includes('BLANK_SHARE')) missing.push(at);
      }
    }
    expect(missing).toEqual([]);
    // markRevoked, advanceShare's revoke, revokeAllFrom, the account's link change, Home's sign-out, and (D1077) the
    // sweep after the owner raised the sessions floor.
    expect(found.map((f) => f.split(':')[0]).sort()).toEqual(['apps/api/src/home/revoke.ts', 'apps/api/src/links.ts', 'apps/api/src/vault/floor.ts', 'apps/api/src/vault/shares.ts', 'apps/api/src/vault/shares.ts', 'apps/api/src/vault/shares.ts']);
  });
});
