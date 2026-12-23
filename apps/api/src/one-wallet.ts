// One wallet per person: the check before a new Google or email wallet opens (POST /v1/login), or a sign-in is added to
// a wallet (POST /v1/link).
//
// A person who used Google here and comes back by email (or the other way round) would open a second, empty wallet. The
// email issuer knows which Google account and which email address belong together, so before this API sends the first
// sign-in of a wallet it asks the issuer (`wallet-check`, over the service binding). The issuer writes a mark for this
// attempt and looks for a mark of the other sign-in in one step, so of two sign-ins at the same moment one is refused.
//
// The rules this file keeps:
// - No certain "yes" means nothing is sent: no binding, no answer in time, an answer we can't read, a failed read of
//   the switch. A login without a link whose wallet the chain shows is never asked about and never waits for any of it.
// - A mark is taken back only by the attempt that wrote it, and only when that attempt certainly sent nothing. In any
//   other case it stays until its sign-in can no longer open a wallet; the cost is that the person's OTHER sign-in waits.
// - The clean-up runs after the check has answered, however late: taken back before the issuer had written it, the
//   mark would be left behind.
// - Everything from the check to its clean-up is kept alive after the caller has gone (`waitUntil`).
//
// The switch (`one_wallet`, one row in this database, staff only) says what happens to a new wallet: `off`, the sign-in
// is listed here before it is sent; `report`, the issuer marks it and says what it would have refused, and is asked once
// more, beside the sign-in, whether it would have had an answer at all; `closing`, no new wallets for about a minute; `on`,
// the check decides.
//
// SECURITY: a `sub`, a mark id or a token never goes into a log line, an error, a count or an alert here.
import {
  type CheckedSignIn,
  type RefusalReason,
  type WalletCheckAnswer,
  type WalletCheckRequest,
  type WalletResultRequest,
  WALLET_CHECK_PATH,
  WALLET_CHECK_WAIT_MS,
  WALLET_RESULT_PATH,
  WALLET_RESULT_WAIT_MS,
  parseWalletCheckAnswer,
} from '@hana-id/console-core';
import { base64UrlEncode } from './bytes.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import { before } from './near/tx.ts';
import type { PoolRelayResult } from './relayer-pool.ts';
import type { SessionStanding } from './session-standing.ts';
import type { Settled } from './settle.ts';

export type OneWalletState = 'off' | 'report' | 'closing' | 'on';
const STATES: readonly string[] = ['off', 'report', 'closing', 'on'];

export interface SwitchRead {
  state: OneWalletState;
  /** Every wallet ever opened in the scope is known to the check (a `one_wallet_scopes` row; no row means older). */
  complete: boolean;
  readAtMs: number;
}

/**
 * A state read longer ago than this is read again before it is used. Turning the check on waits a minute after closing
 * the door, for requests that still hold the old state: none may hold it longer than that.
 */
export const SWITCH_MAX_AGE_MS = 20_000;
/** The pause before `wallet-result` is sent a second (and last) time. */
export const RESULT_RETRY_MS = 1000;

/** The switch and the scope's row, always from the database. Throws when it can't be read or has no row: nothing opens then. */
export async function readSwitch(env: Pick<Env, 'DB'>, scopeId: string): Promise<SwitchRead> {
  const readAtMs = Date.now();
  const row = await env.DB.prepare('SELECT state, EXISTS (SELECT 1 FROM one_wallet_scopes WHERE scope_id = ?1) AS complete FROM one_wallet WHERE id = 1').bind(scopeId).first<{ state: string; complete: number }>();
  if (!row || !STATES.includes(row.state)) throw new Error('one_wallet has no usable row');
  return { state: row.state as OneWalletState, complete: row.complete === 1, readAtMs };
}

/** Whether the check decides now. False when the switch can't be read. */
export async function oneWalletOn(env: Pick<Env, 'DB'>): Promise<boolean> {
  try {
    return (await env.DB.prepare('SELECT state FROM one_wallet WHERE id = 1').first<{ state: string }>())?.state === 'on';
  } catch {
    return false;
  }
}

/** The chain says this sign-in opens a wallet here: its own, or as an active member of an account. A guess never counts. */
export const opensWallet = (s: SessionStanding): boolean => s.confirmed && (s.member !== undefined || s.opened === true);

export type SignInToMark = CheckedSignIn & { tokenEndMs: number };

/** A sign-in as the check takes it, or null: a passkey has no address, so nothing is known to compare it with. */
export function signInToMark(t: { provider: string; sub: string; expMs: number }): SignInToMark | null {
  return t.provider === 'google' || t.provider === 'email' ? { provider: t.provider, sub: t.sub, tokenEndMs: t.expMs } : null;
}

export interface NewWalletAsk {
  /** The sign-ins that would open or join a wallet: the one that logs in first, or the one being added. */
  signIns: SignInToMark[];
  /** The account root the login opens with its link, or the one a sign-in is added to; null: a wallet of its own. */
  joins: { provider: string; sub: string } | null;
  /** The chain didn't say whether this sign-in has a wallet. */
  unread: boolean;
  noGoogleHere: boolean;
  /** The page sent this beside its `google-match` call, which only the check makes safe: refused while it doesn't decide. */
  matchFirst: Promise<boolean>;
  /** The link starts later (a day's wait), so a success does not mean that the linked sign-in opens a wallet yet. */
  linkWaits: boolean;
  /** A sign-in is added to a wallet (`/v1/link`): counted as `link`, not as `new`. */
  adds?: true;
}

export type Verdict =
  | { open: true; how: 'open' | 'listed' }
  | { open: false; reason: RefusalReason | 'match_first'; method?: 'google' | 'email'; root?: 'passkey' };

const UNAVAILABLE: Verdict = { open: false, reason: 'unavailable' };

/** 16 random bytes in base64url: one per attempt. */
export const newMarkId = (): string => base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));

/** A call to the email issuer over the binding: no client address and no Origin, so the issuer knows it is ours. */
export const askIssuer = (issuer: Fetcher, path: string, body: unknown): Promise<Response> =>
  issuer.fetch(`https://email-issuer.internal${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export interface CheckAt {
  requestId: string;
  endpoint: string;
  appId: string;
  scopeId: string;
}

/** How an attempt ended, as far as it is certain; null: nobody knows, and the mark stays. */
export type AttemptEnd = WalletResultRequest['outcome'] | null;

/**
 * One attempt to open a wallet, from the check to its clean-up. `verdict` never rejects. The caller then either hands
 * over the relay (`sent`), or sends nothing and calls `abandon`.
 */
export class NewWalletAttempt {
  readonly verdict: Promise<Verdict>;
  /** The issuer's answer, whenever it comes; null when it failed. Undefined while (or when) the issuer isn't asked. */
  private answered: Promise<WalletCheckAnswer | null> | undefined;
  private markId: string | undefined;
  private readonly listed: string[] = [];
  private readonly counts: string[] = [];
  /** Report: what the check would have refused with, once it is known. Nothing but the count waits for it. */
  private would: Promise<RefusalReason | undefined> | undefined;
  /** Report: tries what `on` would also have waited for. Only for a sign-in that is sent: each may cost many reads of NEAR. */
  private trial: (() => Promise<RefusalReason | undefined>) | undefined;
  private relayed = false;
  private linkIsWaiting = false;
  private ended = false;
  private readonly closed: Promise<void>;
  private close!: () => void;

  private readonly startedAt = Date.now();
  private readonly env: Env;
  private readonly exec: Pick<ExecutionContext, 'waitUntil'> | undefined;
  private readonly at: CheckAt;
  private readonly ask: NewWalletAsk;

  constructor(env: Env, exec: Pick<ExecutionContext, 'waitUntil'> | undefined, at: CheckAt, switchRead: Promise<Settled<SwitchRead>>, ask: NewWalletAsk) {
    this.env = env;
    this.exec = exec;
    this.at = at;
    this.ask = ask;
    this.closed = new Promise<void>((resolve) => (this.close = resolve));
    // Before anything is written: a caller that goes away can't stop the attempt between its mark and its clean-up.
    exec?.waitUntil(this.closed);
    this.verdict = this.decide(switchRead).catch(() => UNAVAILABLE);
  }

  private async decide(switchRead: Promise<Settled<SwitchRead>>): Promise<Verdict> {
    const first = await switchRead;
    if (!first.ok) throw first.error;
    const matchFirst = await this.ask.matchFirst;
    let now = Date.now() - first.value.readAtMs > SWITCH_MAX_AGE_MS ? await readSwitch(this.env, this.at.scopeId) : first.value;
    for (let again = false; ; again = true) {
      if (matchFirst && now.state !== 'on') return { open: false, reason: 'match_first' };
      if (now.state === 'closing') return UNAVAILABLE;
      if (now.state !== 'off') return this.check(now.state, now.complete);
      if (await this.list()) return { open: true, how: 'listed' };
      // The list no longer takes entries, so the switch has moved since it was read: read once more, never twice.
      if (again) return UNAVAILABLE;
      now = await readSwitch(this.env, this.at.scopeId);
    }
  }

  /**
   * Lists the attempt's sign-ins as sent without a check, before they are sent. The statement itself looks at the
   * switch, so an entry can't slip in after the list was handed over. All of them, or none.
   */
  private async list(): Promise<boolean> {
    const rows = this.ask.signIns.map((s) => ({ id: newMarkId(), s }));
    // Remembered before the write: one that failed for us may still have landed.
    this.listed.push(...rows.map((r) => r.id));
    const now = Date.now();
    const insert = 'INSERT INTO one_wallet_unchecked (mark_id, scope_id, provider, sub, at, token_end_ms) SELECT ?1, ?2, ?3, ?4, ?5, ?6 FROM one_wallet WHERE id = 1 AND state IN (\'off\', \'report\')';
    const written = await this.env.DB.batch(rows.map(({ id, s }) => this.env.DB.prepare(insert).bind(id, this.at.scopeId, s.provider, s.sub, now, s.tokenEndMs)));
    if (rows.length === 0 || !written.every((w) => w.meta.changes === 1)) return false;
    this.counts.push('listed');
    return true;
  }

  private async check(mode: 'report' | 'on', complete: boolean): Promise<Verdict> {
    const answer = await this.askInTime(mode, complete);
    if (answer?.person) this.counts.push('held_people');
    if (mode === 'report') {
      if (answer?.result === 'open') {
        this.would = Promise.resolve(answer.would);
        this.trial = () => this.couldAnswer(complete).then((could) => (could ? answer.would : 'unavailable'));
        return { open: true, how: 'open' };
      }
      // `on` would have refused this person.
      this.counts.push('would:unavailable');
      // Report never keeps anyone out, but a sign-in nobody marked has to be on the list, or "complete" would be wrong.
      return (await this.list()) ? { open: true, how: 'listed' } : UNAVAILABLE;
    }
    if (!answer) return UNAVAILABLE;
    if (answer.result === 'open') return { open: true, how: 'open' };
    return { open: false, reason: answer.reason, ...(answer.method ? { method: answer.method } : {}), ...(answer.root ? { root: answer.root } : {}) };
  }

  /** The issuer's answer within the limit, else null. The call itself is never cut off: `finish` waits for its end. */
  private async askInTime(mode: 'report' | 'on', complete: boolean): Promise<WalletCheckAnswer | null> {
    const issuer = this.env.EMAIL_ISSUER;
    if (!issuer) return this.failed('no_issuer_binding');
    const { signIns, joins, unread, noGoogleHere } = this.ask;
    const markId = newMarkId();
    const body: WalletCheckRequest = { v: 1, mode, scopeId: this.at.scopeId, complete, markId, marks: signIns, joins: joins as WalletCheckRequest['joins'], unread, noGoogleHere };
    this.markId = markId;
    const answered = this.askOnce(issuer, body);
    this.answered = answered;
    try {
      return await before(answered, Date.now() + WALLET_CHECK_WAIT_MS);
    } catch {
      return this.failed('timeout');
    }
  }

  private async askOnce(issuer: Fetcher, body: WalletCheckRequest): Promise<WalletCheckAnswer | null> {
    const of = body.mode === 'trial' ? 'trial_' : '';
    try {
      const res = await askIssuer(issuer, WALLET_CHECK_PATH, body);
      if (res.status !== 200) {
        await res.body?.cancel();
        return this.failed(`${of}issuer_${res.status}`);
      }
      return parseWalletCheckAnswer(await res.json()) ?? this.failed(`${of}bad_answer`);
    } catch {
      return this.failed(`${of}issuer_unreachable`);
    }
  }

  /**
   * Report: `on` also reads the other sign-ins on NEAR, which report doesn't wait for. Tried beside the sign-in, within
   * the same limit, for the count alone. Never rejects.
   */
  private async couldAnswer(complete: boolean): Promise<boolean> {
    const { signIns, joins, unread, noGoogleHere } = this.ask;
    const body: WalletCheckRequest = { v: 1, mode: 'trial', scopeId: this.at.scopeId, complete, markId: this.markId!, marks: signIns, joins: joins as WalletCheckRequest['joins'], unread, noGoogleHere };
    try {
      const answer = await before(this.askOnce(this.env.EMAIL_ISSUER!, body), Date.now() + WALLET_CHECK_WAIT_MS);
      return answer?.result === 'open' && answer.would !== 'unavailable';
    } catch {
      this.failed('trial_timeout');
      return false;
    }
  }

  private failed(code: string): null {
    log({ event: 'wallet_check_failed', requestId: this.at.requestId, endpoint: this.at.endpoint, appId: this.at.appId, scopeId: this.at.scopeId, code }, 'error');
    return null;
  }

  /**
   * The sign-in has been handed to the relay. Its end is taken from the relay's own promise, so it is told whatever
   * becomes of the request around it.
   */
  sent(relayed: Promise<PoolRelayResult>, walletOpened: (r: PoolRelayResult) => boolean): void {
    this.relayed = true;
    if (this.trial) this.would = this.trial();
    const metric = this.ask.adds ? 'link' : 'new';
    relayed.then(
      (r) => {
        const opened = walletOpened(r);
        const neverSent = !opened && r.neverSent === true;
        if (!neverSent) this.counts.push(metric);
        this.linkIsWaiting = opened && this.ask.linkWaits;
        // With a link that waits, one result would speak for both sign-ins, and the linked one opens no wallet yet.
        void this.finish(neverSent ? 'not_sent' : opened && !this.ask.linkWaits ? 'has_wallet' : null);
      },
      () => {
        this.counts.push(metric);
        void this.finish(null);
      },
    );
  }

  /** Nothing was sent, for any reason. Does nothing once `sent` was called. */
  abandon(): void {
    if (!this.relayed) void this.finish('not_sent');
  }

  /** Without an execution context the clean-up has to be waited for; with one it runs on after the answer. */
  settled(): Promise<void> {
    return this.exec ? Promise.resolve() : this.closed;
  }

  private async finish(end: AttemptEnd): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    try {
      const verdict = await this.verdict;
      if (!verdict.open && verdict.reason !== 'match_first') this.counts.push(`refused:${verdict.reason}`);
      // Its marks have no result for a day, though nothing about them is unknown: the hourly job takes them off that count.
      const waiting = this.linkIsWaiting && verdict.open && verdict.how === 'open' ? this.ask.signIns.map(() => LINK_WAITS) : [];
      await Promise.all([this.tell(end), end === 'not_sent' ? this.unlist() : null, countOneWallet(this.env, this.at.appId, this.counts), this.countWould(), countOneWallet(this.env, this.at.scopeId, waiting, jobHourOf(this.startedAt))]);
    } catch {
      log({ event: 'wallet_check_cleanup_failed', requestId: this.at.requestId, endpoint: this.at.endpoint, appId: this.at.appId, code: 'internal' }, 'error');
    } finally {
      this.close();
    }
  }

  private async countWould(): Promise<void> {
    const would = await this.would;
    if (would) await countOneWallet(this.env, this.at.appId, [`would:${would}`]);
  }

  /** Tells the issuer how the attempt ended, once its own answer is in: a late mark can only be taken back after it was written. */
  private async tell(end: AttemptEnd): Promise<void> {
    if (end === null || !this.markId || !this.env.EMAIL_ISSUER) return;
    const answer = await this.answered;
    if (answer?.result === 'open' && !answer.marked) return;
    const body: WalletResultRequest = { v: 1, scopeId: this.at.scopeId, markId: this.markId, outcome: end };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RESULT_RETRY_MS));
      try {
        const res = await before(askIssuer(this.env.EMAIL_ISSUER, WALLET_RESULT_PATH, body), Date.now() + WALLET_RESULT_WAIT_MS);
        await res.body?.cancel();
        if (res.status === 204) return;
      } catch {
        // Tried once more; after that the mark only keeps the other sign-in waiting until this one's token ends.
      }
    }
    log({ event: 'wallet_result_failed', requestId: this.at.requestId, endpoint: this.at.endpoint, appId: this.at.appId, scopeId: this.at.scopeId, code: end }, 'warn');
  }

  /** Takes the attempt's own entries off the list again. One the switch has already handed over stays with the issuer. */
  private async unlist(): Promise<void> {
    if (this.listed.length === 0) return;
    await this.env.DB.batch(this.listed.map((id) => this.env.DB.prepare('DELETE FROM one_wallet_unchecked WHERE mark_id = ?1 AND copied_at IS NULL').bind(id)));
  }
}

const HOUR_MS = 3_600_000;
/** Per scope: marks of links that went out and now wait their day. */
export const LINK_WAITS = 'link_waits';
/** The hour under which the job at :31 counts a mark of this time: it looks at the 60 minutes up to :29 (one-wallet-job.ts). */
export const jobHourOf = (ms: number): number => hourOf(ms + 31 * 60_000);
export const hourOf = (ms: number): number => ms - (ms % HOUR_MS);

/** Adds one to each metric of `who` (an app id) for this hour. Counting never fails a sign-in. */
export async function countOneWallet(env: Pick<Env, 'DB'>, who: string, metrics: readonly string[], now: number = Date.now()): Promise<void> {
  if (metrics.length === 0) return;
  try {
    await env.DB.batch(metrics.map((m) => env.DB.prepare('INSERT INTO one_wallet_hours (hour_ms, who, metric, count) VALUES (?1, ?2, ?3, 1) ON CONFLICT (hour_ms, who, metric) DO UPDATE SET count = count + 1').bind(hourOf(now), who, m)));
  } catch {
    log({ event: 'one_wallet_count_failed', appId: who, code: 'internal' }, 'warn');
  }
}

/** What a refused attempt is answered. Nothing was sent, so the page may use the same sign-in again. */
export function newWalletRefusal(v: Extract<Verdict, { open: false }>): { status: number; body: Record<string, unknown>; headers: Record<string, string> } {
  const method = v.method ? { method: v.method } : {};
  const no = (code: string, error: string, more: Record<string, unknown> = {}): { status: number; body: Record<string, unknown>; headers: Record<string, string> } => ({ status: 409, body: { error, code, ...more }, headers: {} });
  switch (v.reason) {
    case 'has_wallet':
      return no('other_sign_in_has_wallet', 'The other sign-in with this address already has a wallet here', { ...method, ...(v.root ? { root: v.root } : {}) });
    case 'in_use':
      return no('other_sign_in_in_use', 'The other sign-in with this address was just used here', method);
    case 'no_address':
      return no('google_address_needed', 'The address of this Google account is not known yet');
    case 'google_unknown':
      return no('google_wallet_unknown', 'A Google wallet here has no known address');
    case 'link_pending':
      return no('link_pending', 'The other sign-in with this address waits to be linked');
    case 'match_first':
      return no('match_first', 'Wait for google-match, then sign in');
    case 'unavailable':
      return { status: 503, body: { error: 'New wallets can’t be opened right now, try again', code: 'wallet_check_unavailable' }, headers: { 'retry-after': '2' } };
  }
}
