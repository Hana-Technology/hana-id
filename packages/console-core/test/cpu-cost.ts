// The "no rule is slow" tests' measure (D891, D924, D956): what one call of each function costs, read so that a loaded
// machine weighs on every function alike. Used by address-shape.test.ts and names.test.ts.
//
// 2026-12-07 (D956's dated line): the tests compared wall-clock batches of equal call counts, the best of seven
// interleaved rounds. Under verify's load (load average 15 to 35 from the other agents' work besides verify's own
// steps) that still failed about ten times in a day (the address-shape rule's ratio 10.5 to 15.8 against 10, for a
// rule measured linear: 4 times the text, 3.7 to 4.0 times the work). Two causes: a batch on the long text took 4 times
// as long as one on the short, so it was likelier to be cut by the scheduler in every round, while the short text's
// best round still fitted in a quiet moment; and wall-clock time counts the time the thread waits for a core.

/** This thread's CPU time in ms (user and system): time spent waiting for a core isn't counted. */
const cpuNow: () => number =
  typeof process.threadCpuUsage === 'function'
    ? () => {
        const u = process.threadCpuUsage();
        return (u.user + u.system) / 1_000;
      }
    : () => performance.now(); // Node 22 before 22.19 has no per-thread figure: wall clock, as before

/** About how long one timed sample runs, in ms of CPU time: long enough for the timer, short enough to be cut rarely. */
const SAMPLE_MS = 2;
const ROUNDS = 9;

/**
 * The cost of one call of each of `fs`, in ms of this thread's CPU time: the best of nine samples each. Every function
 * is first called twice (its first, unoptimised calls), then sized: a sample repeats it as many times as fill about
 * 2 ms, so a sample on a long text and one on a short text run about as long and are as likely to be disturbed. The
 * functions are sampled in turn within each round, the order swapped every round.
 */
export function perCallCosts(fs: readonly (() => unknown)[]): number[] {
  const repeats = fs.map((f) => {
    f();
    f();
    let one = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const t = cpuNow();
      f();
      one = Math.min(one, cpuNow() - t);
    }
    return Math.min(10_000, Math.max(1, Math.ceil(SAMPLE_MS / Math.max(one, 0.001))));
  });
  const best = fs.map(() => Number.POSITIVE_INFINITY);
  for (let r = 0; r < ROUNDS; r++) {
    for (let j = 0; j < fs.length; j++) {
      const k = r % 2 === 0 ? j : fs.length - 1 - j;
      const n = repeats[k]!;
      const t = cpuNow();
      for (let i = 0; i < n; i++) fs[k]!();
      best[k] = Math.min(best[k]!, (cpuNow() - t) / n);
    }
  }
  return best.map((b) => Math.max(b, 0.000_1)); // below the timer's resolution, a floor rather than a zero
}
