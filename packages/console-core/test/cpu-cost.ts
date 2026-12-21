// The "no rule is slow" tests' measure (D891, D924, D956): what one call of each function costs, read so that a loaded
// machine weighs on every function alike. Used by address-shape.test.ts and names.test.ts.
//
// 2026-12-07 (D956's dated line): the tests compared wall-clock batches of equal call counts, the best of seven
// interleaved rounds. Under verify's load (load average 15 to 35 from the other agents' work besides verify's own
// steps) that still failed about ten times in a day (the address-shape rule's ratio 10.5 to 15.8 against 10, for a
// rule measured linear: 4 times the text, 3.7 to 4.0 times the work). Two causes: a batch on the long text took 4 times
// as long as one on the short, so it was likelier to be cut by the scheduler in every round, while the short text's
// best round still fitted in a quiet moment; and wall-clock time counts the time the thread waits for a core.

// 2026-12-21: on GitHub's Linux runners both tests ran past their 30 s (about 140 and 115 s for the two tests' files,
// 1.5 s each on the dev Mac). Linux's per-thread figure (getrusage RUSAGE_THREAD, behind process.threadCpuUsage) moves
// only at the scheduler's tick, every 1 to 4 ms, where macOS's moves by the microsecond. Sizing a sample, a call well
// under a tick read as 0 ms, so it was repeated 2,000 times instead of the few that fill 2 ms, a long text's thousand
// times longer than meant; and a 2 ms sample on a 4 ms clock reads 0 or 4. The clock is now the first of the three
// below whose readings move in steps of at most FINE_MS, measured where it runs. Linux's whole-process figure
// (RUSAGE_SELF) brings the running thread's time up to date when read, so on Linux it is tried first: the per-thread
// one there passed one measurement (fine steps for a moment) and failed the next (0.53 ms), so the verdict is now the
// largest of several measurements.

/** A clock in ms. */
export type Clock = { readonly name: string; readonly now: () => number };

/** How many measurements a verdict takes, and how many steps each. */
const MEASUREMENTS = 7;
const STEPS = 9;

/**
 * The steps a clock's readings move in, in ms: the largest of seven measurements, each the median of nine steps (a
 * median, so one step that also holds a garbage collection or a compile of this loop doesn't count against a fine
 * clock); Infinity if it doesn't move often enough within `budgetMs`.
 */
export function resolutionMs(now: () => number, budgetMs = 400): number {
  for (let i = 0; i < 10; i++) now(); // the first calls, which may set up the binding
  const end = performance.now() + budgetMs;
  let largest = 0;
  for (let m = 0; m < MEASUREMENTS; m++) {
    const steps: number[] = [];
    let last = now();
    while (steps.length < STEPS && performance.now() < end) {
      const t = now();
      if (t !== last) {
        steps.push(t - last);
        last = t;
      }
    }
    if (steps.length < STEPS) return Number.POSITIVE_INFINITY;
    largest = Math.max(largest, steps.sort((a, b) => a - b)[STEPS >> 1]!);
  }
  return largest;
}

/** A clock whose steps are at most this, in ms, times a 2 ms sample to within a few per cent. */
export const FINE_MS = 0.05;

/** A clock as chosen, with the steps it was measured to move in. */
export type ChosenClock = Clock & { readonly resolutionMs: number };

/** The first of `clocks` whose steps are at most FINE_MS; the last one otherwise. Each is measured once. */
export function pickClock(clocks: readonly Clock[], resolution: (now: () => number) => number = resolutionMs): ChosenClock {
  for (const c of clocks) {
    const r = resolution(c.now);
    if (r <= FINE_MS) return { ...c, resolutionMs: r };
  }
  const last = clocks[clocks.length - 1]!;
  return { ...last, resolutionMs: resolution(last.now) };
}

const cpuMs = (u: NodeJS.CpuUsage): number => (u.user + u.system) / 1_000;
const threadCpu: Clock[] = typeof process.threadCpuUsage === 'function' ? [{ name: 'thread CPU', now: () => cpuMs(process.threadCpuUsage()) }] : [];
const processCpu: Clock = { name: 'process CPU', now: () => cpuMs(process.cpuUsage()) };

/**
 * On macOS this thread's CPU time (time spent waiting for a core isn't counted), else this process's; on Linux the
 * process's first (its other threads, the garbage collector's helpers, weigh on every function alike); else the wall
 * clock (Node 22 before 22.19 has no per-thread figure). `resolutionMs` is the measurement it was chosen on.
 */
export const CLOCK: ChosenClock = pickClock([
  ...(process.platform === 'linux' ? [processCpu, ...threadCpu] : [...threadCpu, processCpu]),
  { name: 'wall', now: () => performance.now() },
]);

/** About how long one timed sample runs, in ms of CPU time: long enough for the timer, short enough to be cut rarely. */
const SAMPLE_MS = 2;
const ROUNDS = 9;

/**
 * The cost of one call of each of `fs`, in ms of CPU time (`cpuNow`, CLOCK's by default): the best of nine samples
 * each. Every function is first called twice (its first, unoptimised calls), then sized: a sample repeats it as many times as fill about
 * 2 ms, so a sample on a long text and one on a short text run about as long and are as likely to be disturbed. The
 * functions are sampled in turn within each round, the order swapped every round.
 */
export function perCallCosts(fs: readonly (() => unknown)[], cpuNow: () => number = CLOCK.now): number[] {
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
