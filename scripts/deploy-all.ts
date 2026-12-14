// deploy-all.ts <env> [--confirm <code>] [--contract-after]
//
// `corepack pnpm deploy:all <env>` (D1050): install, deploy:prepare's reads, one summary, one confirmation bound to
// that plan (a code, or the env name typed in a terminal), then deploy:migrate, deploy:env and the deploy tag. Without
// a terminal the first run prints the code and changes nothing. See lib/deploy-all.ts and docs/operations.md
// "Simpler deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_ALL_USAGE, deployAll } from './lib/deploy-all.ts';

let interrupted = false;
// Ctrl-C reaches the running command too (same process group); this process then reports where it stopped.
process.on('SIGINT', () => {
  interrupted = true;
});

run(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(DEPLOY_ALL_USAGE);
    return;
  }
  process.exitCode = await deployAll(argv, { interrupted: () => interrupted });
}, DEPLOY_ALL_USAGE);
