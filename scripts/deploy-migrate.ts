// deploy-migrate.ts <env> [--dry-run] [--yes]
//
// `corepack pnpm deploy:migrate <env>` (D989): applies the migrations deploy:prepare listed for this commit (the usage
// ledger's, then each D1's), after the person types the env name, then checks the ledger reads identical. Stops at the
// first failure saying which databases changed. See lib/deploy-prepare.ts and docs/operations.md "Simpler deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_MIGRATE_USAGE, deployMigrate } from './lib/deploy-prepare.ts';
import { createRecorder } from './lib/run-record.ts';

let interrupted = false;
// Ctrl-C reaches the running command too (same process group); this process then reports where it stopped.
process.on('SIGINT', () => {
  interrupted = true;
});

run(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(DEPLOY_MIGRATE_USAGE);
    return;
  }
  // The run record (D1093): the run's events only, in .secrets/<env>/runs/, for the deploy console.
  const rec = createRecorder('deploy:migrate', { folder: false });
  process.exitCode = await deployMigrate(argv, { interrupted: () => interrupted, onEvent: rec.onEvent });
}, DEPLOY_MIGRATE_USAGE);
