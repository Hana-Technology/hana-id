// Verdicts: what one check's run means, and who has to act. Section 3 of the plan ("Telling refusals apart") turns the
// evidence of a run into one of them; the run's exit code follows from the set (exitCodeFor).

export type ProviderCause = 'quota' | 'cors' | 'slow-or-down' | 'refused';

export type Verdict =
  | { kind: 'passed'; note?: string }
  /** Something of ours failed: the page, the vault, the window, the CSP or our Workers. */
  | { kind: 'ours'; reason: string }
  /** A provider failed: an EVM RPC, NEAR RPC or the mail service, named by host. */
  | { kind: 'provider'; host: string; cause: ProviderCause; reason: string }
  /** The harness itself: the browser didn't start, the page server, a check that threw. */
  | { kind: 'harness'; reason: string }
  | { kind: 'wallet-low'; chainId: number; reason: string }
  | { kind: 'not-run-budget'; host: string; reason: string }
  | { kind: 'owed-by-hand'; reason: string };

export type VerdictKind = Verdict['kind'];

/**
 * The exit codes (docs/operations.md "Live smoke test"):
 *   0  every check passed (an "owed by hand" line doesn't fail the run)
 *   1  something of ours failed
 *   2  only provider, harness, wallet or budget trouble (as deploy-check's "a provider down")
 *   3  the run didn't start: cool-down, a refused env, bad arguments
 */
export const EXIT = Object.freeze({ passed: 0, ours: 1, trouble: 2, refused: 3 });

export function exitCodeFor(verdicts: readonly Verdict[]): number {
  if (verdicts.some((v) => v.kind === 'ours')) return EXIT.ours;
  if (verdicts.some((v) => v.kind !== 'passed' && v.kind !== 'owed-by-hand')) return EXIT.trouble;
  if (!verdicts.some((v) => v.kind === 'passed')) return EXIT.trouble;
  return EXIT.passed;
}

/** One response seen during a check: host, status and whether a JSON-RPC body named a limit. Never a body. */
export interface SeenResponse {
  host: string;
  status: number;
  limitError?: boolean;
}

/** A request that got no response: its host and whether it timed out (otherwise: refused, reset, blocked). */
export interface SeenFailure {
  host: string;
  timedOut: boolean;
  /** The console or the failure named CORS for it. */
  cors?: boolean;
}

/** What a check saw. The hosts are classed by the manifest: ours (Workers we run) and providers (third parties). */
export interface Evidence {
  /** Hosts a Content Security Policy refused (console "Refused to connect", or a securitypolicyviolation event). */
  cspBlocked?: readonly string[];
  /** Providers missing from the `/approve` response's connect-src. */
  connectSrcMissing?: readonly string[];
  responses?: readonly SeenResponse[];
  failures?: readonly SeenFailure[];
  ourHosts: ReadonlySet<string>;
  providerHosts: ReadonlySet<string>;
  /** The check's own expectation (what the window or the page shows) was met. */
  expectationMet: boolean;
  /** What the check expected, for the verdict's reason when it was not met. */
  expectation: string;
}

/** Turns a check's evidence into its verdict, in the order of the plan's table: the first matching row wins. */
export function classify(e: Evidence): Verdict {
  const csp = [...(e.cspBlocked ?? []), ...(e.connectSrcMissing ?? [])];
  if (csp.length) return { kind: 'ours', reason: `Content Security Policy refused ${[...new Set(csp)].join(', ')}` };
  const cors = (e.failures ?? []).find((f) => f.cors && e.providerHosts.has(f.host));
  if (cors) return { kind: 'provider', host: cors.host, cause: 'cors', reason: `CORS refused by ${cors.host}` };
  const responses = e.responses ?? [];
  const quota = responses.find((r) => e.providerHosts.has(r.host) && (r.status === 429 || r.status === 403 || r.limitError));
  if (quota) {
    const what = quota.limitError ? 'a limit error' : `HTTP ${quota.status}`;
    return { kind: 'provider', host: quota.host, cause: 'quota', reason: `${quota.host} answered ${what}; not retried, and real sign-ins from this network may be affected too` };
  }
  const ours5xx = responses.find((r) => e.ourHosts.has(r.host) && r.status >= 500);
  if (ours5xx) return { kind: 'ours', reason: `${ours5xx.host} answered HTTP ${ours5xx.status}` };
  const down = responses.find((r) => e.providerHosts.has(r.host) && r.status >= 500) ?? (e.failures ?? []).find((f) => e.providerHosts.has(f.host));
  if (down) {
    const what = 'status' in down ? `HTTP ${down.status}` : down.timedOut ? 'a timeout' : 'no response';
    return { kind: 'provider', host: down.host, cause: 'slow-or-down', reason: `${down.host}: ${what}` };
  }
  const ourFailure = (e.failures ?? []).find((f) => e.ourHosts.has(f.host));
  if (!e.expectationMet && ourFailure) return { kind: 'ours', reason: `${ourFailure.host}: ${ourFailure.timedOut ? 'a timeout' : 'no response'}; expected ${e.expectation}` };
  if (e.expectationMet) return { kind: 'passed' };
  // Every provider answered and the window still disagrees: ours until shown otherwise.
  return { kind: 'ours', reason: `expected ${e.expectation}` };
}

/**
 * Whether a failed check may run once more (plan section 8): only on a provider timeout or 5xx, and only once. Never
 * on a quota refusal, a CSP or CORS refusal, or anything of ours.
 */
export const mayRetry = (v: Verdict, retried: boolean): boolean => !retried && v.kind === 'provider' && v.cause === 'slow-or-down';

/** One short phrase for a verdict, for the summary line and the report. */
export function describeVerdict(v: Verdict): string {
  switch (v.kind) {
    case 'passed':
      return v.note ? `passed (${v.note})` : 'passed';
    case 'ours':
      return `ours: ${v.reason}`;
    case 'provider':
      return `provider ${v.host} (${v.cause}): ${v.reason}`;
    case 'harness':
      return `harness: ${v.reason}`;
    case 'wallet-low':
      return `wallet low on ${v.chainId}: ${v.reason}`;
    case 'not-run-budget':
      return `not run: budget (${v.host}): ${v.reason}`;
    case 'owed-by-hand':
      return `owed by hand: ${v.reason}`;
  }
}
