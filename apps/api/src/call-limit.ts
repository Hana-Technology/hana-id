// The free plan's call limit per invocation, as the API's code sees it (D1141, phase 1; docs/operations.md "The API
// cron's call budget"). Cloudflare allows a Workers Free invocation 50 outside subrequests; the 51st `fetch()` throws
// ("Too many subrequests"), and so does every one after it. D1 answers "Too many API requests by single Worker
// invocation" past its own limit. Neither says anything about the provider that was asked, so neither must look like
// one that is down:
//
// - `SubrequestLimitHit`: the platform refused the call. Never a failover, never an endpoint marked down; logged under
//   its own name (`subrequest_limit`), never as `near_unavailable`.
// - `CallBudgetSpent`: a job's own cap (`CallBudget`) ran out before the call was sent: nothing was sent. The job
//   stops, and what is left waits for its next run without losing a try.
//
// Both are "stops", not failures: a caller that keeps a retry count or an attempt count leaves it as it was.

/** A job's outside calls left in one run: taken one per fetch, before it is sent. */
export class CallBudget {
  private spent = 0;
  constructor(readonly max: number) {}

  get left(): number {
    return Math.max(0, this.max - this.spent);
  }

  get used(): number {
    return this.spent;
  }

  /** One call, or false (and nothing taken) when none is left. */
  take(): boolean {
    if (this.left === 0) return false;
    this.spent++;
    return true;
  }
}

/** Thrown before a call a job's CallBudget has no room for: nothing was sent. */
export class CallBudgetSpent extends Error {
  readonly code = 'out_of_budget';
  constructor() {
    super('The run’s call budget for this job is spent');
    this.name = 'CallBudgetSpent';
  }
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
  if (err instanceof CallBudgetSpent) return 'out_of_budget';
  return isSubrequestLimit(err) ? 'subrequest_limit' : null;
}

/** The code a NEAR read's failure is logged with: the platform's limit by its own name, else `near_unavailable`. */
export const nearFailureCode = (err: unknown): 'subrequest_limit' | 'out_of_budget' | 'near_unavailable' => callStop(err) ?? 'near_unavailable';
