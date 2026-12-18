// check-reviewed-programs.ts <env>
//
// Read-only (simpler approvals piece 6, piece E): do Sodax's programs still run the recorded code under the recorded
// owners, on both public providers of each network? Exits 1 if not, or if the providers disagree or one answers
// empty; exits 2 when the only failures are providers that didn't answer (the check couldn't run: run it again later).
// Any exit but 0 blocks a deploy. Run by a person before a deploy that carries reviewed Sodax calls, and regularly (docs/operations.md "Sodax
// upgrade watch"); never in the approval window. See lib/reviewed-programs-check.ts.
import { run } from './lib/cli.ts';
import { CHECK_REVIEWED_PROGRAMS_USAGE, checkReviewedProgramsMain } from './lib/reviewed-programs-check.ts';

run(async () => {
  process.exitCode = await checkReviewedProgramsMain(process.argv.slice(2));
}, CHECK_REVIEWED_PROGRAMS_USAGE);
