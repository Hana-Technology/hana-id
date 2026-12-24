// When a web address an owner adds works, in the one sentence the Web addresses tab and the review page share.
import { durationWords } from '@hana-id/console-core/duration-words';

/** `waitMs`: the API's wait after the email (0: none); unnamed when the API didn't say. */
export const worksWhen = (waitMs: number | null | undefined): string =>
  waitMs === 0 ? 'It works as soon as we’ve emailed your organisation.' : typeof waitMs === 'number' ? `It works ${durationWords(waitMs)} after we’ve emailed your organisation.` : 'It works after we’ve emailed your organisation.';
export const OWNER_CAN_REMOVE = 'An owner can remove it at any time.';
