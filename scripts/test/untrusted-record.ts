// The record with no program trusted: every Sodax record as a record of anyone else, so that a difference in it
// fails the check. The watch's tests of what each difference is (reviewed-programs-check, -sui, -solana) run on it:
// the comparison is the same for every record, and only the trusted path turns a failure into a note, which
// the trusted-partner tests in reviewed-programs-check.test.ts test (reviewed-programs-trusted.test.ts holds which records are trusted).
import type { ReviewedProgramRecord } from '../lib/reviewed-programs-record.ts';

export function untrusted<R extends ReviewedProgramRecord>(record: R): R {
  return { ...record, programs: record.programs.map(({ trusted: _trusted, ...p }) => p) };
}
