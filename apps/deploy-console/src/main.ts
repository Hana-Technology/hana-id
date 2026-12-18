// `pnpm deploy:console [env] [--port <n>]` (D1086, D1094): the deploy console, a page on 127.0.0.1 for the operator of
// this checkout: status, a Deploy button that runs deploy:all's steps (./deploy.ts), and the contract's Build and Check
// (contract:prepare, contract:verify: ./contract-run.ts). Started with --sign, also the contract's Propose, Approve and
// Execute (contract:propose, contract:approve, contract:execute), which sign; without it they are refused and no key
// file is opened. It prints one link (with this
// start's token) and runs until Ctrl-C. See ./server.ts for what keeps the port safe, and docs/operations.md "Deploy
// console" for what it shows and does.
import { randomBytes } from 'node:crypto';
import { consoleActions, consoleData, contractRunning, deployRunning, ignoreOutputErrors, onStopSignals } from './data.ts';
import { deployController, nextActions } from './deploy.ts';
import { readRuns } from './runs.ts';
import { consoleEnvs, consoleManifest } from './envs.ts';
import { DEFAULT_PORT, parseArgs, USAGE } from './args.ts';
import { HOST, TOKEN_PARAM, startConsoleServer } from './server.ts';

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(`${args.error}\n\n${USAGE}`);
    return 1;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const envs = consoleEnvs();
  if (args.env !== null) {
    const got = consoleManifest(args.env);
    if ('why' in got) {
      console.error(`${got.why}. The console shows the deployed testnet envs: ${envs.join(', ') || 'none here'}`);
      return 1;
    }
  }
  if (!envs.length) {
    console.error('No deployed testnet env in envs/: nothing to show');
    return 1;
  }
  const token = randomBytes(32).toString('base64url');
  const data = consoleData();
  const controller = deployController({ sign: args.sign, envs: () => envs, runningElsewhere: (e) => deployRunning(e), contractRunningElsewhere: (e) => contractRunning(e), next: (e) => nextActions(readRuns(e, { tags: [] }).latest) });
  const actions = consoleActions(controller, { envs: () => envs });
  let started;
  try {
    started = await startConsoleServer({ token, port: args.port ?? DEFAULT_PORT, data, actions });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || args.port !== null) throw e;
    started = await startConsoleServer({ token, port: 0, data, actions });
  }
  const env = args.env ?? envs[0]!;
  console.log(`Deploy console on ${HOST}:${started.port}. Open:\n\n  http://${HOST}:${started.port}/?${TOKEN_PARAM}=${token}&env=${env}\n`);
  console.log('Deploy from the page or from your terminal (pnpm deploy:all <env>). The link works once, in one browser tab. Ctrl-C stops the console, and a deploy it runs stops before its next step.');
  console.log(args.sign ? 'Signing is on (--sign): Propose, Approve and Execute sign on sandbox envs, one transaction per code you type.' : 'Signing is off: start with --sign to Propose, Approve and Execute from the page.');
  await new Promise<void>((resolve) => {
    // Ctrl-C, a kill or the terminal closing: the wrangler reads (in their own process groups) are stopped first; a
    // deploy the console runs stops before its next step (its commands got the terminal's Ctrl-C too), ends its
    // record, and then the console ends.
    onStopSignals(
      () => {
        // The terminal may be gone (SIGHUP): a write to it then fails, and must not end the console mid-step.
        ignoreOutputErrors();
        if (controller.busy()) console.log('\nStopping: the deploy stops before its next step. Ctrl-C again quits at once.');
        controller.interrupt();
        started.server.close();
        started.server.closeAllConnections();
        void controller.idle().then(() => resolve());
      },
      { busy: () => controller.busy() },
    );
  });
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(`deploy:console: ${(e as Error).message}`);
    process.exitCode = 1;
  },
);
