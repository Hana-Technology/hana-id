// deploy-all.ts <env> [--confirm <code>] [--contract-after]
//
// `corepack pnpm deploy:all <env>` (D1051): install, deploy:prepare's reads, one summary, one confirmation bound to
// that plan (a code, or the env name typed in a terminal), then deploy:migrate, deploy:env and the deploy tag. Without
// a terminal the first run prints the code and changes nothing. See lib/deploy-all.ts and docs/operations.md
// "Simpler deploy".
import { run } from './lib/cli.ts';
import { DEPLOY_ALL_USAGE, deployAll } from './lib/deploy-all.ts';
import { createRecorder } from './lib/run-record.ts';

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
  // The run record (D1086): events and the run's text and step logs in .secrets/<env>/runs/, for the deploy console.
  const rec = createRecorder('deploy:all');
  const log = (l: string) => {
    console.log(l);
    rec.log(l);
  };
  const code = await deployAll(argv, { interrupted: () => interrupted, log, onEvent: rec.onEvent, envDeps: { logDir: rec.logDir } });
  // A temp log folder (the record's fallback) goes when the run passed (PR 441's follow-up, 4).
  rec.finish(code);
  process.exitCode = code;
}, DEPLOY_ALL_USAGE);
