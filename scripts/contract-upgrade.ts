// contract-upgrade.ts <prepare|propose|approve|execute|verify> <env> [options]
//
// `corepack pnpm contract:<step> <env>` (D991): a hana-signer upgrade through the council as guided steps a person runs:
// prepare (builds and reads only), propose, approve (one member per run), execute (once the wait is over), verify
// (reads only). Each step that signs asks for the env name to be typed. See lib/contract-upgrade.ts and
// docs/operations.md "Upgrading the contract".
import { run } from './lib/cli.ts';
import { CONTRACT_UPGRADE_USAGE, contractUpgrade } from './lib/contract-upgrade.ts';

run(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(CONTRACT_UPGRADE_USAGE);
    return;
  }
  process.exitCode = await contractUpgrade(argv);
}, CONTRACT_UPGRADE_USAGE);
