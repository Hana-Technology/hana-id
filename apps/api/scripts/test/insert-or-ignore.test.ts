// Source check (after PR 201): `INSERT OR IGNORE` skips a row that breaks a CHECK or NOT NULL constraint without an
// error, so it is used only where that is handled. Every security event writer, and the issuer key sync's two
// tables, ignores a repeat of its key alone (`ON CONFLICT (…) DO NOTHING`); test/event-writes.test.ts checks what each
// caller then does with a refused row. The two billing writers keep `INSERT OR IGNORE` on purpose: the NEAR relay's
// looks the row up after a write that changed nothing (a refused row is a miss, D863), and the EVM sponsorship
// records' (not live) would otherwise fail the send's settlement in the same batch, a decision of its own.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { repoRoot } from '@hana-id/env';
import { describe, expect, it } from 'vitest';

/** Every .ts/.mjs/.js source file under `dir`, tests and dependencies excluded. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'test' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mts|mjs|js)$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(p);
  }
  return out;
}

const root = repoRoot;
const DIRS = ['apps/api/src', 'apps/admin/src', 'apps/email-issuer/src', 'scripts'];
const files = DIRS.flatMap((d) => sources(join(root, d)));

/** Each SQL string literal that starts with `INSERT` and names `table`, cut at the literal's closing quote. */
function inserts(table: RegExp): { file: string; sql: string }[] {
  const out: { file: string; sql: string }[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/INSERT\b/gu)) {
      const quote = src[m.index - 1];
      if (quote !== "'" && quote !== '"' && quote !== '`') continue;
      const end = src.indexOf(quote, m.index);
      const sql = src.slice(m.index, end === -1 ? undefined : end);
      // A statement (`INSERT [OR …] INTO`), not a comment quoting the words.
      if (/^INSERT\s+(?:OR\s+\w+\s+)?INTO\b/iu.test(sql) && table.test(sql)) out.push({ file: relative(root, f), sql });
    }
  }
  return out;
}

describe('INSERT OR IGNORE only where a refused row is handled', () => {
  it('the only statements left with it are the two billing writers’', () => {
    const left = inserts(/./u).filter((s) => /\bOR\s+IGNORE\b/iu.test(s.sql));
    expect(left.map((s) => `${s.file}: ${/INTO\s+(\w+)/iu.exec(s.sql)?.[1]}`).sort()).toEqual([
      'apps/api/src/evm/sponsor-billing.ts: evm_sponsor_billing',
      'apps/api/src/evm/sponsor-billing.ts: evm_sponsor_billing',
      'apps/api/src/evm/sponsor-billing.ts: evm_sponsor_billing',
      'apps/api/src/near/relay-billing.ts: near_relay_billing',
    ]);
  });

  it('every security event writer ignores a repeat of the id only', () => {
    const events = inserts(/\bINTO\s+security_events\b/iu);
    // The writers, one statement each (the address mismatch report's since PR 201).
    expect(new Set(events.map((s) => s.file)).size).toBeGreaterThanOrEqual(15);
    for (const s of events) expect(s.sql, s.file).toMatch(/\bON CONFLICT \(id\) DO NOTHING\s*$/u);
  });

  it('the issuer key sync’s records ignore a repeat of their key only', () => {
    const keyed = inserts(/\bINTO\s+issuer_key_missing\b/iu);
    expect(keyed).toHaveLength(1);
    expect(keyed[0]!.sql).toMatch(/ON CONFLICT \(provider, kid\) DO NOTHING$/u);
    const proposals = inserts(/\bINTO\s+issuer_key_proposals\b/iu).filter((s) => !/\bOR\s+REPLACE\b/iu.test(s.sql));
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.sql).toMatch(/ON CONFLICT \(provider, kid, op\) DO NOTHING$/u);
  });
});
