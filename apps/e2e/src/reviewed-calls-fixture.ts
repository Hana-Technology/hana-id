// TEST ONLY: the reviewed program calls with every entry signed, for the e2e suite's REVIEWED_PROGRAMS_ENV (D1078,
// D1080). Not a review. Each record is the entry's own identity, with a note path that doesn't exist (the core tests
// check that only real notes are in core's table) and a fixed test-only hash, which this fixture's own notes table holds.
// The swap entries' records also cover the partner fee (piece D, D1089: `fees`, the pinned SODAX_FEE_READING), so the
// "Fee" row and its amber line can be seen running too.
// The e2e copy of @hana-id/web's src/auth/reviewed-list.ts re-exports this module (src/stack.ts
// `withSignedReviewedCalls`). Nothing under packages/ imports it, so no deployed build can reach it
// (packages/web/test/auth/reviewed-programs.test.ts and apps/e2e/test/stack.test.ts check both).
import { REVIEWED_PROGRAMS, type ReviewedProgramCall, SODAX_FEE_READING, reviewNotePath } from '@hana-id/core/decode';

/** The review date of the test-only records. */
export const E2E_REVIEW_DATE = '2026-12-15';
/** The test-only note hash: non-zero hex, the hash of no note. */
export const E2E_NOTE_HASH = 'e2e0'.repeat(16);

export const WINDOW_REVIEWED_PROGRAMS: readonly ReviewedProgramCall[] = Object.freeze(
  REVIEWED_PROGRAMS.map((e) =>
    Object.freeze({
      ...e,
      waitsOn: Object.freeze([]),
      review: Object.freeze({
        reviewer: 'Ting Tze Chuen',
        second: 'Mark Jones',
        date: E2E_REVIEW_DATE,
        note: reviewNotePath(e, E2E_REVIEW_DATE),
        noteSha256: E2E_NOTE_HASH,
        decision: 'D1078',
        entry: e.id,
        program: e.program,
        code: e.code,
        ...(e.reading === 'swap' ? { fees: Object.freeze({ implementation: SODAX_FEE_READING.implementation, implementationCodeHash: SODAX_FEE_READING.implementationCodeHash }) } : {}),
      }),
    }),
  ),
);
export const WINDOW_REVIEW_NOTES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(WINDOW_REVIEWED_PROGRAMS.map((e) => [e.review!.note, e.review!.noteSha256])));
