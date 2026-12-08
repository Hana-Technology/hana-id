// check-instant-signin.ts <env> --key <pk_…> [--origin <origin>] [--expect off|on] [--d1]
//
// Read-only (D982): is instant sign-in on a deployed env what its switches say? The API's early fields and new routes,
// and on both NEAR providers the fingerprint contract (v5), its view and the session-pool keys. Safe at any time: it
// writes nothing, raises no alert and relays nothing. See lib/instant-signin-check.ts and docs/operations.md
// "Instant sign-in: checking a deployed environment".
import { run } from './lib/cli.ts';
import { CHECK_INSTANT_SIGNIN_USAGE, checkInstantSigninMain } from './lib/instant-signin-check.ts';

run(async () => {
  process.exitCode = await checkInstantSigninMain(process.argv.slice(2));
}, CHECK_INSTANT_SIGNIN_USAGE);
