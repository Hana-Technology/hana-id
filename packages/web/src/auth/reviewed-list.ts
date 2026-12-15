// The reviewed program calls the approval window reads with (D1078, simpler approvals piece 6, piece C): core's own
// list, as built, and nothing else. One name for it so the window has one source: the page passes it to the summary
// and to its own "is there a card" check alike. test/auth/reviewed-programs.test.ts pins that it is core's list
// itself. (The e2e suite's screenshot build alone compiles a copy of this file with the entries signed, so the card
// can be seen running: apps/e2e/src/build.ts `buildReviewedShotsPages`; never a deployed build.)
import { REVIEWED_PROGRAMS, type ReviewedProgramCall } from '@hana-id/core/decode';

export const WINDOW_REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS;
