// The reviewed program calls the approval window reads with (D1078, simpler approvals piece 6, piece C): core's own
// list and its checked-in review notes, as built, and nothing else. One name for each, so the window has one source:
// the page passes them to the summary and to its own "is there a card" check alike. test/auth/reviewed-programs.test.ts
// pins that they are core's own objects and that this file is exactly these lines. (The e2e suite's screenshot build
// alone compiles a copy of this file that re-exports a test-only fixture from apps/e2e instead, so the card can be seen
// running: apps/e2e/src/build.ts `buildReviewedProgramsPages`. No deployed build is made from that copy.)
import { PROGRAM_REVIEW_NOTES, REVIEWED_PROGRAMS, type ReviewedProgramCall } from '@hana-id/core/decode';

export const WINDOW_REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS;
export const WINDOW_REVIEW_NOTES: Readonly<Record<string, string>> = PROGRAM_REVIEW_NOTES;
