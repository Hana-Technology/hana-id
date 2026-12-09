// Generated Worker configs for the config-pins-the-account check (PR 273's re-check): a temp root holding
// `apps/<app>/wrangler.jsonc` with the given Worker names and account, as a gen writes them (a comment line first).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testTempDir } from './temp.ts';

/** A fresh root with one generated config per `dir` (e.g. `apps/api`), each naming its Worker and `accountId`. */
export function wranglerConfigRoot(configs: Readonly<Record<string, string>>, accountId: string): string {
  const root = testTempDir('hana-wrangler-config-');
  for (const [dir, name] of Object.entries(configs)) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'wrangler.jsonc'), `// generated\n${JSON.stringify({ name, account_id: accountId })}\n`);
  }
  return root;
}
