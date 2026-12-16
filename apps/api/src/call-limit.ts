// The free plan's call limit per invocation, as the API's code sees it (D1141, phase 1; docs/operations.md "The API
// cron's call budget"). Cloudflare allows a Workers Free invocation 50 outside subrequests; the 51st `fetch()` throws
// ("Too many subrequests"), and so does every one after it. D1 answers "Too many API requests by single Worker
// invocation" past its own limit. Neither says anything about the provider that was asked, so neither must look like
// one that is down:
//
// - `SubrequestLimitHit`: the platform refused the call. Never a failover, never an endpoint marked down; logged under
//   its own name (`subrequest_limit`), never as `near_unavailable`.
// - `OutOfBudget`: the run's budget (CronBudget below: the job's share, or its own cap, CallBudget) ran out before the
//   call was sent: nothing was sent. The job stops, and what is left waits for its next run without losing a try.
//
// Both are "stops", not failures: a caller that keeps a retry count or an attempt count leaves it as it was.

/**
 * A job's outside calls left in one run: taken one per fetch (or ledger statement), before it is sent. With a `parent`
 * every call takes one of the parent's too, and none is taken when the parent has none left: a job's ceiling inside
 * the run's CronBudget, or a part of a job (the issuer keys' views, one EVM chain's reads) inside the job's share.
 */
export class CallBudget {
  private spent = 0;
  private cap: number;
  private refusals = 0;
  private closed = false;
  constructor(
    max: number,
    private readonly parent?: CallBudget,
  ) {
    this.cap = Math.max(0, max);
  }

  /** The most this budget may take (after `close`, what it took). */
  get max(): number {
    return this.cap;
  }

  get left(): number {
    const own = Math.max(0, this.cap - this.spent);
    return this.parent ? Math.min(own, this.parent.left) : own;
  }

  get used(): number {
    return this.spent;
  }

  /** Calls refused for want of room (the job's work they were for waits for its next run). */
  get refused(): number {
    return this.refusals;
  }

  /** One call, or false (and nothing taken) when none is left. */
  take(): boolean {
    if (this.left === 0) return this.refuse();
    this.spent++;
    this.parent?.take();
    return true;
  }

  /**
   * Whether `n` more calls fit, for a job that decides before a step whether to start it; a no counts as a refusal
   * (the step waits for the next run). Takes nothing.
   */
  fits(n: number): boolean {
    return this.left >= n || this.refuse();
  }

  /** `n` calls at once (a job that counts a step's worst case before it starts), or false and none taken. */
  takeMany(n: number): boolean {
    if (this.left < n) return this.refuse();
    for (let i = 0; i < n; i++) this.take();
    return true;
  }

  /** A refusal, counted here and in every budget above (a job's share sees its parts' refusals). Always false. */
  private refuse(): false {
    // After close the job's turn is over: a straggler's call (a read still in flight when its phase ended) is refused
    // but is no work left for the next run, so it is not counted.
    if (!this.closed) this.refusals++;
    this.parent?.refuse();
    return false;
  }

  /** No more calls through this budget: what it did not take goes back to whoever gave it (CronBudget.settle). */
  close(): void {
    this.cap = this.spent;
    this.closed = true;
  }

  /**
   * The platform's limit was hit (SubrequestLimitHit): every later call of the invocation fails the same way, so this
   * budget and every one above it take nothing more (in a run's CronBudget, every job's share is spent at once).
   */
  spendAll(): void {
    // Not a close: what is refused after it is still work left for the next run.
    this.cap = this.spent;
    this.parent?.spendAll();
  }
}

/**
 * A metered call found its budget spent (D1141): nothing was sent. Never a failover, never an endpoint marked down,
 * never a lost try: what it was for waits for the job's next run. The admin Worker's `OutOfBudget` (apps/admin mail.ts)
 * is the model.
 */
export class OutOfBudget extends Error {
  readonly code = 'out_of_budget';
  constructor() {
    super('The run’s call budget for this job is spent');
    this.name = 'OutOfBudget';
  }
}

/** Takes one call of `budget` (when there is one), or throws OutOfBudget: for a call site that sends one call itself. */
export function charge(budget: CallBudget | undefined): void {
  if (budget && !budget.take()) throw new OutOfBudget();
}

/** The platform refused the call: the invocation's subrequests are spent (every later call fails the same way). */
export class SubrequestLimitHit extends Error {
  readonly code = 'subrequest_limit';
  constructor() {
    super('The invocation’s subrequest limit was reached');
    this.name = 'SubrequestLimitHit';
  }
}

/** Cloudflare's own wording for a spent invocation's `fetch` ("Too many subrequests"). */
const PLATFORM_LIMIT = /Too many subrequests/iu;

/**
 * Whether the error the runtime THREW from a `fetch()` call itself (never an answer, never a body, never an error built
 * from a provider's text) is the platform's limit. Only the two places that catch `fetch()`'s own rejection ask this
 * (near/rpc.ts `callOne`, issuer-keys.ts's JWKS fetch), and they wrap it in SubrequestLimitHit: a provider whose
 * JSON-RPC error or HTML page says "Too many subrequests" stays an ordinary answer or failover (security review of
 * PR 503).
 */
export function isPlatformLimitThrow(err: unknown): boolean {
  return err instanceof Error && !(err instanceof SubrequestLimitHit) && err.name !== 'RpcError' && PLATFORM_LIMIT.test(err.message);
}

/** Whether `err` is the platform's limit as our own code wrapped it (SubrequestLimitHit): never a match on text. */
export function isSubrequestLimit(err: unknown): boolean {
  return err instanceof SubrequestLimitHit;
}

export type CallStop = 'out_of_budget' | 'subrequest_limit';

/** Why the call was never answered when that was a limit (a job's budget, the platform's), else null. */
export function callStop(err: unknown): CallStop | null {
  if (err instanceof OutOfBudget) return 'out_of_budget';
  return isSubrequestLimit(err) ? 'subrequest_limit' : null;
}

/** The code a NEAR read's failure is logged with: the platform's limit by its own name, else `near_unavailable`. */
export const nearFailureCode = (err: unknown): 'subrequest_limit' | 'out_of_budget' | 'near_unavailable' => callStop(err) ?? 'near_unavailable';

/** One job's part of a run's CronBudget, as the run's `api_cron_budget` line shows it. */
export interface CronShare {
  /** The job's ceiling (its declared worst case: cron-schedule.ts). */
  ceiling: number;
  /** What the run gave it: the ceiling, or less when the pool had less left. */
  share: number;
  /** Calls it made (for a job that counts a step's worst case before it starts, what it counted). */
  used: number;
  /** Calls refused for want of room: work left for the job's next run. */
  refused: number;
}

/**
 * One cron run's outside calls (D1141, phase 2; docs/operations.md "The API cron's call budget"): `total` (40 of the
 * free plan's 50) shared by every job of the run, one share per job, given in the order the run asks for them. The
 * run asks for the safety jobs' shares first (each its whole ceiling: the sessions floor, the owner allowance, the
 * relay funds, the billing nonce check, then the issuer keys), runs them, and `settle`s: what they did not use goes back
 * to the pool. Then the backlog jobs' shares (late outcomes, billing reads, usage, the roll-up, the EVM relay check),
 * each its ceiling or what is left, in that order. So a backlog can never take what a safety job needs, and a run can
 * never send more than `total`: a call past a job's share throws OutOfBudget before it is sent. The platform's own
 * limit (SubrequestLimitHit) spends every share at once (CallBudget.spendAll).
 */
export class CronBudget {
  /** Every share's parent: the run's calls, whoever made them. */
  private readonly root: CallBudget;
  private readonly shares = new Map<string, { ceiling: number; share: number; budget: CallBudget }>();

  constructor(readonly total: number) {
    this.root = new CallBudget(total);
  }

  /** Calls no share holds yet. */
  get unreserved(): number {
    let held = 0;
    for (const s of this.shares.values()) held += s.budget.max;
    return Math.max(0, this.total - held);
  }

  /** Calls the run made so far, every job's together. */
  get used(): number {
    return this.root.used;
  }

  /** Whether the platform's limit spent the run (a share's spendAll reached the root). */
  get limitHit(): boolean {
    return this.root.max < this.total;
  }

  /**
   * `job`'s share: its `ceiling`, or what the pool has left when that is less (0 when nothing is). Asked once per job
   * a run; a second ask returns the first share.
   */
  share(job: string, ceiling: number): CallBudget {
    const had = this.shares.get(job);
    if (had) return had.budget;
    const n = Math.min(Math.max(0, ceiling), this.unreserved);
    const budget = new CallBudget(n, this.root);
    this.shares.set(job, { ceiling, share: n, budget });
    return budget;
  }

  /** The end of a phase: every share given so far is closed, and what it did not use goes back to the pool. */
  settle(): void {
    for (const s of this.shares.values()) s.budget.close();
  }

  /** Each job's ceiling, share, use and refusals, in the order they were given. */
  summary(): Record<string, CronShare> {
    const out: Record<string, CronShare> = {};
    for (const [job, s] of this.shares) out[job] = { ceiling: s.ceiling, share: s.share, used: s.budget.used, refused: s.budget.refused };
    return out;
  }

  /** The jobs that left work for their next run: a call (or a step) refused for want of room. */
  deferred(): string[] {
    return Object.entries(this.summary())
      .filter(([, s]) => s.refused > 0)
      .map(([job]) => job);
  }
}
