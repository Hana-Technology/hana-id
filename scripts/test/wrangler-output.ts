// What `wrangler deploy` prints for the API Worker, in wrangler 4.151.1's own shape, for the deploy tests. No log of a
// real API deploy is kept in the repo, so the lines are built the way that wrangler builds them (its `triggersDeploy`,
// read in the installed wrangler-dist/cli.js; deploy-env.test.ts checks those calls are still there):
//
//   logger.log(`Deployed ${workerName} triggers`, formatTime(deployMs));   formatTime: `(${(ms / 1e3).toFixed(2)} sec)`
//   for (const target of targets) logger.log(" ", target);                 a cron's target: `schedule: ${trigger}`
//   logger.log("Current Version ID:", versionId);                           (deploy(), after the triggers)
//
// wrangler's logger joins its arguments with node's util.format, as here.
import { format } from 'node:util';

export interface ApiDeployOutput {
  /** The Worker's name (the "Deployed … triggers" line). */
  worker?: string;
  /** The targets before the crons: a custom domain as wrangler's renderRoute writes it, or the workers.dev URL. */
  places?: string[];
  /** The cron schedules (each listed as `schedule: <cron>`). */
  crons?: string[];
}

export const VERSION_ID = '0b6f2c1e-0000-4000-8000-000000000000';

export function apiDeployOutput(o: ApiDeployOutput = {}): string {
  const worker = o.worker ?? 'hana-id-api-sandbox-dev';
  const targets = [...(o.places ?? ['api.example.test (custom domain)']), ...(o.crons ?? ['* * * * *']).map((trigger) => `schedule: ${trigger}`)];
  const lines = [
    format('Uploaded', worker, `(${(3104 / 1e3).toFixed(2)} sec)`),
    ...(targets.length ? [format(`Deployed ${worker} triggers`, `(${(804 / 1e3).toFixed(2)} sec)`), ...targets.map((target) => format(' ', target))] : [format('No targets deployed for', worker, `(${(804 / 1e3).toFixed(2)} sec)`)]),
    format('Current Version ID:', VERSION_ID),
  ];
  return `${lines.join('\n')}\n`;
}
