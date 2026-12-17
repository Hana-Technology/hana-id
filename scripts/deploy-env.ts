// deploy-env.ts <env> [--dry-run] [--yes] [--from <step> | --only <step,…>] [--skip-verify-check "<reason>"] [--strict]
//
// `corepack pnpm deploy:env <env>`: every Worker of a testnet env deployed from this checkout in the runbook's order,
// then checked, by one command run by a person (D958; a step toward D415). Never applies a migration, deploys a
// contract or uploads a secret. See lib/deploy-env.ts and docs/operations.md "One-command deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_ENV_USAGE, deployEnv } from './lib/deploy-env.ts';
import { createRecorder } from './lib/run-record.ts';

let interrupted = false;
// Ctrl-C reaches the running command too (same terminal); this process then reports where it stopped.
process.on('SIGINT', () => {
  interrupted = true;
});

run(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(DEPLOY_ENV_USAGE);
    return;
  }
  // The run record (D1086): events and the run's text and step logs in .secrets/<env>/runs/, for the deploy console.
  const rec = createRecorder('deploy:env');
  const log = (l: string) => {
    console.log(l);
    rec.log(l);
  };
  const code = await deployEnv(argv, { interrupted: () => interrupted, log, onEvent: rec.onEvent, logDir: rec.logDir });
  // A temp log folder (the record's fallback) goes when the run passed (PR 441's follow-up, 4).
  rec.finish(code);
  process.exitCode = code;
}, DEPLOY_ENV_USAGE);
