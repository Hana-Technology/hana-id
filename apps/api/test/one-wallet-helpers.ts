// Test helpers for the check before a new wallet (src/one-wallet.ts): a stand-in for the email issuer that reads every
// body with the shared contract's own parsers and answers what it would, and the switch's rows.
import {
  type WalletCheckAnswer,
  type WalletCheckRequest,
  type WalletImportAnswer,
  type WalletImportRequest,
  type WalletResultRequest,
  WALLET_CHECK_PATH,
  WALLET_IMPORT_PATH,
  WALLET_RESULT_PATH,
  parseWalletCheckAnswer,
  parseWalletCheckRequest,
  parseWalletImportAnswer,
  parseWalletImportRequest,
  parseWalletResultRequest,
} from '@hana-id/console-core';
import { env } from 'cloudflare:workers';
import type { OneWalletState } from '../src/one-wallet.ts';

/** An email sign-in's `sub` as the issuer makes them (`e1.` and 43 characters). */
export const emailSubOf = (name: string): string => `e1.${name}${'x'.repeat(43 - name.length)}`;

/** The mark id of a sign-in only the directory ever told the issuer of. */
const DIRECTORY = 'd'.repeat(22);
const other = { google: 'email', email: 'google' } as const;

export class FakeIssuer {
  readonly checks: WalletCheckRequest[] = [];
  /** Report's second question, beside the sign-in (kept apart from `checks`). */
  readonly trials: WalletCheckRequest[] = [];
  readonly results: WalletResultRequest[] = [];
  readonly imports: WalletImportRequest[] = [];
  /** The marks as the issuer holds them: `${scope} ${sign-in}` and the attempt. */
  marks: { scopeId: string; signIn: string; markId: string; hasWallet: boolean }[] = [];
  /** Google account id → the email sign-in of its address. */
  readonly addresses = new Map<string, string>();
  /** What `wallet-check` answers instead of its own judgement. */
  onCheck: ((body: WalletCheckRequest) => Response | WalletCheckAnswer | Promise<Response | WalletCheckAnswer>) | null = null;
  /** What a trial answers; by default, that the check would have had an answer. */
  onTrial: ((body: WalletCheckRequest) => Response | WalletCheckAnswer | Promise<Response | WalletCheckAnswer>) | null = null;
  onResult: ((body: WalletResultRequest) => Response | Promise<Response>) | null = null;
  onImport: ((body: WalletImportRequest) => Response | WalletImportAnswer | Promise<Response | WalletImportAnswer>) | null = null;

  /** The binding, as the API's bindings hold it. */
  get bindings(): { EMAIL_ISSUER: Fetcher } {
    return { EMAIL_ISSUER: { fetch: (input: RequestInfo | URL, init?: RequestInit) => this.handle(new Request(input as RequestInfo, init)) } as unknown as Fetcher };
  }

  markOf(signIn: string): FakeIssuer['marks'][number] | undefined {
    return this.marks.find((m) => m.signIn === signIn);
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // As the issuer's own guard: these calls are the API's only, never a browser's.
    if (request.headers.get('origin') !== null || request.headers.get('cf-connecting-ip') !== null) return new Response(null, { status: 404 });
    if (request.method !== 'POST' || request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 400 });
    const raw: unknown = await request.json();
    if (url.pathname === WALLET_CHECK_PATH) {
      const body = parseWalletCheckRequest(raw);
      if (!body) return new Response(null, { status: 400 });
      if (body.mode === 'trial') {
        this.trials.push(body);
        return answer(this.onTrial ? await this.onTrial(body) : { v: 1, result: 'open', marked: false, how: 'first' }, parseWalletCheckAnswer);
      }
      this.checks.push(body);
      return answer(this.onCheck ? await this.onCheck(body) : this.judge(body), parseWalletCheckAnswer);
    }
    if (url.pathname === WALLET_RESULT_PATH) {
      const body = parseWalletResultRequest(raw);
      if (!body) return new Response(null, { status: 400 });
      this.results.push(body);
      if (this.onResult) return this.onResult(body);
      const mine = (m: FakeIssuer['marks'][number]): boolean => m.scopeId === body.scopeId && m.markId === body.markId;
      if (body.outcome === 'has_wallet') this.marks.filter(mine).forEach((m) => (m.hasWallet = true));
      else this.marks = this.marks.filter((m) => !mine(m) || m.hasWallet);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === WALLET_IMPORT_PATH) {
      const body = parseWalletImportRequest(raw);
      if (!body) return new Response(null, { status: 400 });
      this.imports.push(body);
      return answer(this.onImport ? await this.onImport(body) : this.take(body), parseWalletImportAnswer);
    }
    return new Response(null, { status: 404 });
  }

  /** One mark per sign-in, unless the other sign-in of the same person has one that this login doesn't join. */
  judge(body: WalletCheckRequest): WalletCheckAnswer {
    for (const m of body.marks) {
      const theirs = m.provider === 'google' ? [this.addresses.get(m.sub)] : [...this.addresses].filter(([, e]) => e === m.sub).map(([g]) => g);
      if (body.mode === 'on' && m.provider === 'google' && theirs[0] === undefined) return { v: 1, result: 'refused', reason: 'no_address' };
      const joined = (signIn: string): boolean => body.joins !== null && signIn === `${body.joins.provider}:${body.joins.sub}`;
      const against = this.marks.find((x) => x.scopeId === body.scopeId && x.markId !== body.markId && theirs.some((t) => t !== undefined && x.signIn === `${other[m.provider]}:${t}`) && !joined(x.signIn));
      if (body.mode === 'on' && against) return { v: 1, result: 'refused', reason: against.hasWallet ? 'has_wallet' : 'in_use', method: other[m.provider] };
    }
    this.write(body);
    return { v: 1, result: 'open', marked: true, how: body.joins ? 'joined' : 'first' };
  }

  write(body: WalletCheckRequest): void {
    for (const m of body.marks) this.marks.push({ scopeId: body.scopeId, signIn: `${m.provider}:${m.sub}`, markId: body.markId, hasWallet: false });
  }

  take(body: WalletImportRequest): WalletImportAnswer {
    const unmarked: number[] = [];
    body.signIns.forEach((s, i) => {
      const had = this.marks.filter((m) => m.scopeId === s.scopeId && m.signIn === `${s.provider}:${s.sub}`);
      if (had.every((m) => m.markId === DIRECTORY)) unmarked.push(i);
      if (had.length === 0) this.marks.push({ scopeId: s.scopeId, signIn: `${s.provider}:${s.sub}`, markId: DIRECTORY, hasWallet: true });
      else had.forEach((m) => (m.hasWallet = true));
    });
    return { v: 1, unmarked, unknown: [] };
  }
}

/** The answer, held to the shared contract as the real issuer's would be. */
function answer(a: Response | object, parse: (raw: unknown) => object | null): Response {
  if (a instanceof Response) return a;
  if (!parse(JSON.parse(JSON.stringify(a)))) throw new Error('The fake issuer answered outside the contract');
  return Response.json(a);
}

export async function setSwitch(state: OneWalletState, db: D1Database = env.DB): Promise<void> {
  await db.prepare('UPDATE one_wallet SET state = ?1, changed_at = ?2, changed_by = ?3 WHERE id = 1').bind(state, Date.now(), 'test').run();
}

export const listed = async (scopeId: string): Promise<{ provider: string; sub: string; token_end_ms: number; copied_at: number | null }[]> =>
  (await env.DB.prepare('SELECT provider, sub, token_end_ms, copied_at FROM one_wallet_unchecked WHERE scope_id = ?1 ORDER BY provider').bind(scopeId).all<{ provider: string; sub: string; token_end_ms: number; copied_at: number | null }>()).results;

/** This app's counts by metric, over every hour. */
export const counted = async (who: string): Promise<Record<string, number>> =>
  Object.fromEntries((await env.DB.prepare('SELECT metric, SUM(count) AS n FROM one_wallet_hours WHERE who = ?1 GROUP BY metric').bind(who).all<{ metric: string; n: number }>()).results.map((r) => [r.metric, r.n]));

/** `db` with some statements failing (an Error) or never answering (`'never'`): `fault` gets the SQL, undefined lets it through. */
export function dbWith(fault: (sql: string) => Error | 'never' | undefined, db: D1Database = env.DB): D1Database {
  const faults = new WeakMap<object, Error | 'never'>();
  const end = (f: Error | 'never'): Promise<never> => (f === 'never' ? new Promise<never>(() => undefined) : Promise.reject(f));
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare')
        return (sql: string) => {
          const f = fault(sql);
          if (!f) return target.prepare(sql);
          const run = (): Promise<never> => end(f);
          const statement: Record<string, unknown> = { first: run, all: run, run, raw: run };
          statement.bind = () => statement;
          faults.set(statement, f);
          return statement;
        };
      if (prop === 'batch')
        return (statements: D1PreparedStatement[]) => {
          const f = statements.map((x) => faults.get(x)).find((x) => x !== undefined);
          return f ? end(f) : target.batch(statements);
        };
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
