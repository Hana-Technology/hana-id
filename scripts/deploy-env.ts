// deploy-env.ts <env> [--dry-run] [--yes] [--from <step> | --only <step,…>] [--skip-verify-check "<reason>"]
//
// `corepack pnpm deploy:env <env>`: every Worker of a testnet env deployed from this checkout in the runbook's order,
// then checked, by one command run by a person (D958; a step toward D415). Never applies a migration, deploys a
// contract or uploads a secret. See lib/deploy-env.ts and docs/operations.md "One-command deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_ENV_USAGE, deployEnv } from './lib/deploy-env.ts';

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
  process.exitCode = await deployEnv(argv, { interrupted: () => interrupted });
}, DEPLOY_ENV_USAGE);
