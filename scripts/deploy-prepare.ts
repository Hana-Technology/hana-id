// deploy-prepare.ts <env>
//
// `corepack pnpm deploy:prepare <env>` (D989): the read-only work before a deploy in one go (deploy:env's checks, app
// names to look at, every database's waiting migrations, restore points, the ledger snapshot), one summary, and the
// next command. Changes nothing on the env. See lib/deploy-prepare.ts and docs/operations.md "Simpler deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_PREPARE_USAGE, deployPrepare } from './lib/deploy-prepare.ts';

run(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(DEPLOY_PREPARE_USAGE);
    return;
  }
  process.exitCode = await deployPrepare(argv);
}, DEPLOY_PREPARE_USAGE);
