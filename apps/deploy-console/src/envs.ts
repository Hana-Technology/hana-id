// The envs the console shows: the deployed testnet envs of envs/*.json (never a local* one, never another network).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Manifest, parseManifest, repoRoot } from '@hana-id/env';

export const ENV_RE = /^[a-z0-9-]{1,40}$/u;

/** envs/<env>.json, parsed, when it is a deployed testnet env; else why not. */
export function consoleManifest(env: string, readText: (env: string) => string | null = manifestText): { m: Manifest } | { why: string } {
  if (!ENV_RE.test(env)) return { why: `not an env name: ${JSON.stringify(env).slice(0, 60)}` };
  if (env.startsWith('local')) return { why: `${env} runs on wrangler dev, never deployed` };
  const text = readText(env);
  if (text === null) return { why: `envs/${env}.json does not exist` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { why: `envs/${env}.json is not JSON` };
  }
  if ((raw as { network?: unknown } | null)?.network !== 'testnet') return { why: `envs/${env}.json is not a testnet env` };
  try {
    const m = parseManifest(env, text);
    return m.network === 'testnet' ? { m } : { why: `envs/${env}.json is not a testnet env` };
  } catch (e) {
    return { why: `envs/${env}.json does not pass the manifest schema: ${(e as Error).message.split('\n')[0]!.slice(0, 200)}` };
  }
}

/** The envs the console can show, by name. */
export function consoleEnvs(o: { list?: () => string[]; readText?: (env: string) => string | null } = {}): string[] {
  const names = (o.list ?? (() => readdirSync(join(repoRoot, 'envs'))))()
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length));
  return names.filter((n) => 'm' in consoleManifest(n, o.readText)).sort();
}

function manifestText(env: string): string | null {
  try {
    return readFileSync(join(repoRoot, 'envs', `${env}.json`), 'utf8');
  } catch {
    return null;
  }
}
