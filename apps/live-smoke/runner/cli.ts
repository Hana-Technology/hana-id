// `pnpm --filter @hana-id/live-smoke smoke:live <env> [--force] [--engine chromium] [--check <id>,…] [--headless]`
import { parseEngines, type EngineName } from './engines.ts';

export interface CliArgs {
  env: string;
  force: boolean;
  engines: EngineName[];
  checks: string[];
  headless: boolean;
  /** Remove the env's kept profiles (after a typed confirmation) and run nothing. */
  resetProfiles: boolean;
}

export const USAGE = 'usage: smoke:live <env> [--force] [--engine chromium] [--check <id>,…] [--headless] | smoke:live <env> --reset-profiles';

/** The arguments, or a thrown Error (the run exits 3 with USAGE). */
export function parseArgs(argv: readonly string[]): CliArgs {
  const rest = [...argv];
  let env: string | undefined;
  let force = false;
  let headless = false;
  let resetProfiles = false;
  let engineArg: string | undefined;
  let checks: string[] = [];
  while (rest.length) {
    const a = rest.shift() as string;
    const value = (flag: string): string => {
      const v = rest.shift();
      if (!v || v.startsWith('--')) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (a === '--force') force = true;
    else if (a === '--headless') headless = true;
    else if (a === '--reset-profiles') resetProfiles = true;
    else if (a === '--engine') engineArg = value(a);
    else if (a === '--check') {
      checks = value(a).split(',').map((s) => s.trim()).filter(Boolean);
      if (!checks.length) throw new Error('--check names no check');
    }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (env) throw new Error(`one env only (got ${env} and ${a})`);
    else env = a;
  }
  if (!env || !/^[a-z0-9-]+$/u.test(env)) throw new Error('name the env: envs/<env>.json');
  if (resetProfiles && (force || headless || engineArg || checks.length)) throw new Error('--reset-profiles takes no other option');
  return { env, force, engines: parseEngines(engineArg), checks, headless, resetProfiles };
}
