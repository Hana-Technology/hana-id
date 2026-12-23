// Every place that makes a scope says, in the same batch, whether the check before a new wallet (src/one-wallet.ts)
// knows all of its wallets: a scope made without that row costs each new person a read of NEAR for good.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const files = (dir: string): string[] => readdirSync(join(repo, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f));

it('each file with INSERT INTO scopes also writes the one_wallet_scopes row, only while the switch is on', () => {
  const places = [...files('apps/api/src'), ...files('scripts/lib')].filter((f) => /INSERT INTO scopes\b/u.test(readFileSync(join(repo, f), 'utf8')));
  // A new place: write the row there too (as these do), then add it here.
  expect(places.sort()).toEqual(['apps/api/src/changes/admin.ts', 'scripts/lib/admin-sql.ts']);
  for (const f of places) expect(readFileSync(join(repo, f), 'utf8'), f).toMatch(/INSERT INTO one_wallet_scopes \(scope_id, at, how\) SELECT [^;]*created[^;]*FROM one_wallet WHERE id = 1 AND state = 'on'/u);
});
