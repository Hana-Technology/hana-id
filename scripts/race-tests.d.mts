// Types of race-tests.mjs (plain Node, so verify runs without the workspace installed), for the tests.
export interface FoundTest {
  file: string;
  line: number;
  title: string;
  /** The test's title after its describes' titles. */
  path: string;
  body: string;
  /** `retry: 0` on the test or one of its describes. */
  noRetry: boolean;
}
export const RACE_TITLE: RegExp;
export function testsOf(file: string, text: string): FoundTest[];
export function sendsCopiesAtOnce(body: string): boolean;
export function looksLikeRace(t: FoundTest): boolean;
export function raceThatRan(file: string, name: string, o: { root: string; read?: (path: string) => string }): boolean;
