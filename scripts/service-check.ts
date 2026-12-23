// service-check.ts <env>
//
// Does what partners use answer, seen from outside? Run hourly by .github/workflows/service-check.yml; exits 1 on any
// problem. Read-only. See lib/service-check.ts.
import { run } from './lib/cli.ts';
import { SERVICE_CHECK_USAGE, serviceCheck } from './lib/service-check.ts';

run(async () => {
  process.exitCode = await serviceCheck(process.argv.slice(2), { log: (line) => console.log(line), env: process.env });
}, SERVICE_CHECK_USAGE);
