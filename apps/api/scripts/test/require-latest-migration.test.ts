// The API's deploy requires the newest hot-DB migration (D931's `--require-migrations`), read from the folder, not a
// literal: a merge that keeps another branch's `package.json` line (an older name) while the folder has a newer file
// fails here, instead of deploying an API whose migration was never checked. A file of its own, so a merge that takes
// another branch's side of build-id.test.ts or stamped-deploy.test.ts can't drop it.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const apiDir = join(import.meta.dirname, '..', '..');
const files = readdirSync(join(apiDir, 'migrations')).filter((f) => f.endsWith('.sql'));
const deploy = (JSON.parse(readFileSync(join(apiDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts.deploy!;

describe('the API deploy requires the newest migration', () => {
  it('every migration file is NNNN_name.sql, and no number is used twice', () => {
    for (const f of files) expect(f, f).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/u);
    const numbers = files.map((f) => f.slice(0, 4));
    expect(numbers.filter((n, i) => numbers.indexOf(n) !== i)).toEqual([]);
  });

  it('`deploy` requires exactly the highest-numbered file in apps/api/migrations', () => {
    const latest = [...files].sort().at(-1)!;
    expect(latest).toMatch(/^\d{4}_/u);
    expect(deploy.match(/--require-migrations DB:(\S+)/u)?.[1]).toBe(latest);
    expect(deploy.match(/--require-migrations/gu)).toHaveLength(1);
  });
});
