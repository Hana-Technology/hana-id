// Structured JSON logs. Only the fields below can be logged, and none of them can hold an email address, a code, a
// `sub`, a token, an access token, a key or a request body (spec "The token": "It logs `jti`, purpose, app, `kid`,
// time; never the email, code, `sub` or the token"). `appId` and `scopeId` are Hana's own ids; `jti` and `kid` are
// public. A log-capture test greps every line of every flow for the address, the code, the `sub` and the tokens.

/** The timed steps of a request (timing.ts), the only names `phases` can hold; docs/api.md says what each one waits for. */
export const STEPS = ['limit', 'app', 'scope', 'keys', 'tokeninfo', 'userinfo', 'hint', 'identities', 'config', 'sign', 'marks', 'address'] as const;
export type Step = (typeof STEPS)[number];

/** Durations in whole milliseconds and yes/no answers, on the `request` line of the timed routes (handlers.ts `TIMED_ROUTES`). */
export interface TimingFields {
  latencyMs?: number | undefined;
  phases?: Partial<Record<Step, number>> | undefined;
  /** The first of those requests this Worker instance served, so its caches are usually empty. */
  firstInInstance?: boolean | undefined;
  /** Every `get_scope` of the request was answered from the instance's 60 s cache. */
  scopeCached?: boolean | undefined;
  /** A NEAR provider failed and the next one was asked. */
  rpcFailover?: boolean | undefined;
}

export interface LogFields extends TimingFields {
  event: string;
  requestId?: string;
  endpoint?: string;
  outcome?: 'ok' | 'rejected' | 'error' | 'suppressed';
  status?: number;
  code?: string;
  appId?: string;
  scopeId?: string;
  purpose?: string;
  jti?: string;
  kid?: string;
  decision?: string;
  /** A mailbox's pseudonymous key prefix (12 characters of an HMAC under K_rl; never the address), for targeted-mailbox logs. */
  subject?: string;
  /** Which limit refused (a name such as `ip:start:10m`, never its key). */
  limit?: string;
  /** Provider HTTP status (SendGrid, Google, KMS, NEAR RPC). */
  providerStatus?: number;
  count?: number;
  /** wallet-check: the API said that every wallet of the scope has a mark, so NEAR is read only for a mark. */
  complete?: boolean | undefined;
  /** wallet-check: a Google sign-in is among those checked, so its address is needed. */
  google?: boolean | undefined;
}

const ms = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const yesNo = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** The timing fields as they may be written, whatever reached `log`: named steps only, whole milliseconds, true or false. */
function timingFields(f: LogFields): TimingFields {
  const given: unknown = f.phases;
  let phases: Partial<Record<Step, number>> | undefined;
  if (typeof given === 'object' && given !== null) {
    for (const step of STEPS) {
      const v = Object.hasOwn(given, step) ? ms((given as Record<string, unknown>)[step]) : undefined;
      if (v !== undefined) (phases ??= {})[step] = v;
    }
  }
  return { latencyMs: ms(f.latencyMs), phases, firstInInstance: yesNo(f.firstInInstance), scopeCached: yesNo(f.scopeCached), rpcFailover: yesNo(f.rpcFailover) };
}

export function log(fields: LogFields, level: 'info' | 'warn' | 'error' = 'info'): void {
  const line = JSON.stringify({ level, ts: new Date().toISOString(), service: 'email-issuer', ...fields, complete: yesNo(fields.complete), google: yesNo(fields.google), ...timingFields(fields) });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
