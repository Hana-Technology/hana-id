// `pnpm deploy:console [env] [--port <n>]` (D1086): the deploy console, a read-only page on 127.0.0.1 for the operator
// of this checkout. It prints one link (with this start's token) and runs until Ctrl-C. See ./server.ts for what keeps
// the port safe, and docs/operations.md "Simpler deploy" for what it shows.
import { randomBytes } from 'node:crypto';
import { consoleData, stopWranglerReads } from './data.ts';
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
  let started;
  try {
    started = await startConsoleServer({ token, port: args.port ?? DEFAULT_PORT, data });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || args.port !== null) throw e;
    started = await startConsoleServer({ token, port: 0, data });
  }
  const env = args.env ?? envs[0]!;
  console.log(`Deploy console (status only) on ${HOST}:${started.port}. Open:\n\n  http://${HOST}:${started.port}/?${TOKEN_PARAM}=${token}&env=${env}\n`);
  console.log('It shows status only: deploys still run in your terminal (pnpm deploy:all <env>). The link works once, in one browser tab; Ctrl-C stops the console.');
  await new Promise<void>((resolve) => {
    const stop = () => {
      // A wrangler read leads its own process group, so Ctrl-C doesn't reach it: stopped here.
      stopWranglerReads();
      started.server.close(() => resolve());
      started.server.closeAllConnections();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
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
