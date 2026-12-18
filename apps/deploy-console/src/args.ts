// deploy:console's arguments (D1086).
import { HOST } from './server.ts';

export const USAGE = `Usage: pnpm deploy:console [env] [--port <n>] [--sign]
  A page on ${HOST} that shows where each testnet env landed, the contract and council, a running deploy:all or
  deploy:env, and the deploy history, with a Deploy button that runs deploy:all's steps (docs/operations.md "Deploy
  console"). wrangler's questions are never answered there: a step wrangler would ask about stops, and you finish it
  in your terminal. Open the link it prints (it works once); Ctrl-C stops it.
  --port <n>   the port (default 4870, or any free one when that is taken)
  --sign       turn on Propose, Approve and Execute (the contract upgrade's council votes and execute, sandbox envs
               only): they sign with the council's and the relayer's keys. Without it the console only watches.`;

export const DEFAULT_PORT = 4870;

export interface MainArgs {
  env: string | null;
  port: number | null;
  help: boolean;
  /** --sign: Propose, Approve and Execute are on. */
  sign: boolean;
}

export function parseArgs(argv: readonly string[]): MainArgs | { error: string } {
  let env: string | null = null;
  let port: number | null = null;
  let help = false;
  let sign = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') help = true;
    else if (a === '--sign') sign = true;
    else if (a === '--port' || a.startsWith('--port=')) {
      const v = a === '--port' ? argv[++i] : a.slice('--port='.length);
      if (!v || !/^\d{1,5}$/u.test(v) || Number(v) < 1024 || Number(v) > 65535) return { error: '--port takes a number from 1024 to 65535' };
      port = Number(v);
    } else if (a.startsWith('-')) return { error: `unknown flag ${a}` };
    else if (env === null) env = a;
    else return { error: 'name at most one env' };
  }
  return { env, port, help, sign };
}
