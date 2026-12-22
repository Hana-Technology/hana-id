// The live smoke test's sign-in: the ordinary email login, into a test inbox the runner can read. No sign-in code of
// its own in the product: it clicks what a person clicks and types what a person types.
//
//   1. Refuses if anything records: a context created with `recordVideo` or `recordHar`, a page with a video, or
//      debug logging (any `DEBUG`, or `PWDEBUG` / `DEBUG_FILE` / `NODE_DEBUG` set), which can print what `fill` types. A trace or a screencast
//      can't be detected, so the runner never starts one; any trace is discarded (`tracing.stop()`, no path) before
//      each value is typed.
//   2. Reads the inbox secret (0600, this user's, a regular file in a private folder) and reads the inbox once: a
//      refused key fails here, before a code is spent, and the ids already there are never taken.
//   3. On the test calls page (its loopback origin checked), clicks `[data-action="login"]`; in the popup, once it is
//      on the env's auth origin, types the inbox address and asks for a code.
//   4. Reads the inbox every 3 s for up to 90 s, with the one call this helper makes, for a mail stamped after the code
//      was asked for, from the manifest's sender, to the inbox, with the sign-in subject. No resend: a lost mail fails
//      the run as "provider: mail" (a resend's code could race the first mail's). A 401/403 is the key, a 429 a quota:
//      either stops at once, never retried.
//   5. Checks the popup's origin again, discards any trace, types the code and waits for `body[data-state="signed-in"]`.
//
// What it says: progress lines in fixed words, and a result whose only text is "signed in after N s" or a failure
// reason. The key, the address and the code are redacted from every line it logs and from the result's line, each
// separately (redact.ts); no screenshot is taken.
import { AGENTMAIL_HOST, addressOf, codeIn, pickMail, readInbox, type InboxRead } from './agentmail.ts';
import { MailboxFileError, readMailboxSecret, type MailboxSecret } from './mailbox.ts';
import { describeError, redactor } from './redact.ts';
import type { CoreContext, SignInFailure, SignInPage, CoreResult } from './types.ts';

export const SEL = {
  state: 'body[data-state]',
  settled: 'body[data-state="signed-in"], body[data-state="error"]',
  login: '[data-action="login"]',
  chooserEmail: '#continue-email',
  address: '#email-address',
  addressOrChooser: '#email-address, #continue-email',
  send: '#email-send',
  code: '#email-code',
  verify: '#email-verify',
} as const;

/** How long the wait for the mail lasts, and how often the inbox is read meanwhile. */
export const MAIL_WAIT_MS = 90_000;
export const POLL_MS = 3_000;
/** The most inbox reads one sign-in makes: the first read, then one per poll. */
export const MAX_INBOX_READS = 1 + Math.ceil(MAIL_WAIT_MS / POLL_MS);
/** Consecutive failed reads (network or 5xx) before the service counts as down. */
const MAX_DOWN_IN_A_ROW = 3;
const STEP_MS = 20_000;
/** From the code typed to the page signed in (the vault verifies, reads the chain and derives the key). */
export const SIGNED_IN_MS = 90_000;
/** Kept for the code and the vault when the runner's time limit cuts the mail wait short. */
const SIGNED_IN_RESERVE_MS = 30_000;
/** The longest failure line, cut after redaction. */
const MAX_LINE = 300;

class Stop extends Error {
  constructor(readonly verdict: 'ours' | 'provider', readonly failure: SignInFailure, readonly reason: string) {
    super(reason);
  }
}

const REASONS: Record<SignInFailure, string> = {
  'secret-file': 'the inbox secret file was refused',
  'recording-on': 'a recorder was on during sign-in',
  'wrong-origin': 'a window was not on the expected origin',
  'inbox-key': 'the inbox key was refused (check the inbox key in the secret file)',
  'inbox-quota': 'provider: quota (the inbox service refused with a limit; no more reads this run)',
  'inbox-down': 'provider: mail (the inbox service did not answer)',
  budget: 'not run: budget (the inbox host’s cap for this run is reached)',
  'mail-late': 'provider: mail (no sign-in mail arrived in time)',
  'no-code': 'the sign-in mail’s preview held no single 6-digit code',
  page: 'the sign-in window did not go as expected',
  'not-signed-in': 'the page did not reach signed-in after the code',
};

const originOf = (url: string): string | null => {
  try {
    const o = new URL(url).origin;
    return o === 'null' ? null : o;
  } catch {
    return null;
  }
};

const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/u;

/** The recorders that can be seen: the context's options, the page's video and Playwright's debug logging. */
function assertNoRecorder(page: SignInPage, ctx: CoreContext): void {
  const o = ctx.contextOptions as CoreContext['contextOptions'] | undefined;
  if (!o || typeof o !== 'object') throw new Stop('ours', 'recording-on', 'refused: the runner gave no context options');
  if (o.recordVideo !== undefined) throw new Stop('ours', 'recording-on', 'refused: the browser context records video (recordVideo)');
  if (o.recordHar !== undefined) throw new Stop('ours', 'recording-on', 'refused: the browser context records a HAR file (recordHar)');
  if (page.video()) throw new Stop('ours', 'recording-on', 'refused: the page records video');
  // Any DEBUG value at all (wildcards such as `*` or `pw*` turn Playwright's logging on too), and PWDEBUG, DEBUG_FILE or
  // NODE_DEBUG (Node's own debug logging) when set: the runner applies the same rule.
  const env = ctx.env ?? process.env;
  for (const name of DEBUG_SWITCHES) {
    if (env[name] !== undefined && (name !== 'DEBUG' || env[name] !== '')) throw new Stop('ours', 'recording-on', `refused: ${name} is set, and debug logging can print typed values`);
  }
}

/** The environment switches that can make Playwright log what `fill` types. */
export const DEBUG_SWITCHES = ['DEBUG', 'PWDEBUG', 'DEBUG_FILE', 'NODE_DEBUG'] as const;

/** The second guard: drops any trace in progress unsaved (Playwright's `stop()` with no path never throws). */
const discardTrace = (page: SignInPage): Promise<void> => page.context().tracing.stop().catch(() => undefined);

export async function signInCore(page: SignInPage, ctx: CoreContext): Promise<CoreResult> {
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const f = ctx.fetch ?? fetch;
  const t0 = now();
  const deadline = t0 + (ctx.timeoutMs ?? Number.POSITIVE_INFINITY);
  let reads = 0;
  let secret: MailboxSecret | null = null;
  let code: string | null = null;
  // Built at each use: the secrets it knows grow as the sign-in goes on.
  const redact = (t: string) => redactor([secret?.apiKey, secret?.inbox, secret?.inbox.split('@')[0], code])(t);
  const log = (line: string) => ctx.log?.(redact(line));
  const done = (alreadySignedIn: boolean): CoreResult => {
    const seconds = Math.round((now() - t0) / 1000);
    return { ok: true, seconds, alreadySignedIn, inboxReads: reads, line: alreadySignedIn ? 'already signed in' : `signed in after ${seconds} s` };
  };

  try {
    const budget = ctx.budget as CoreContext['budget'] | undefined;
    if (!budget || typeof budget.take !== 'function') throw new Stop('ours', 'budget', 'not run: budget (the runner gave no provider budget)');
    if (!LOOPBACK.test(ctx.pageOrigin)) throw new Stop('ours', 'wrong-origin', 'refused: the test page’s origin must be a loopback http origin');
    const authOrigin = originOf(ctx.authOrigin);
    if (!authOrigin?.startsWith('https://') || authOrigin !== ctx.authOrigin) throw new Stop('ours', 'wrong-origin', 'refused: the manifest’s auth origin must be an https origin');
    if (originOf(page.url()) !== ctx.pageOrigin) throw new Stop('ours', 'wrong-origin', 'refused: the page is not the test calls page');
    const popupOnAuth = (p: SignInPage) => {
      if (originOf(p.url()) !== authOrigin) throw new Stop('ours', 'wrong-origin', 'refused: the sign-in window is not on the env’s auth origin');
    };

    // A kept profile may still hold a session.
    await page.waitForSelector(SEL.state, { state: 'attached', timeout: STEP_MS });
    const state = await page.getAttribute('body', 'data-state', { timeout: STEP_MS });
    if (state === 'signed-in') return done(true);

    assertNoRecorder(page, ctx);
    try {
      secret = await readMailboxSecret(ctx.mailboxPath);
    } catch (e) {
      throw new Stop('ours', 'secret-file', e instanceof MailboxFileError ? `refused: ${e.message}` : 'refused: the inbox secret file could not be read');
    }
    const from = addressOf(ctx.expectedFrom);
    if (!from) throw new Stop('ours', 'page', 'the manifest’s sender has no address');
    const s = secret;

    let downInARow = 0;
    const read = async (after?: Date): Promise<Extract<InboxRead, { ok: true }>> => {
      for (;;) {
        if (reads >= MAX_INBOX_READS || !budget.take(AGENTMAIL_HOST)) throw new Stop('provider', 'budget', REASONS.budget);
        reads += 1;
        const r = await readInbox(f, s.inbox, s.apiKey, { limit: after ? 20 : 50, ...(after ? { after } : {}) });
        if (r.ok) {
          downInARow = 0;
          return r;
        }
        if (r.kind === 'key') throw new Stop('ours', 'inbox-key', `${REASONS['inbox-key']}: ${r.status}`);
        if (r.kind === 'quota') throw new Stop('provider', 'inbox-quota', `${REASONS['inbox-quota']}: ${r.status}`);
        downInARow += 1;
        if (downInARow >= MAX_DOWN_IN_A_ROW) throw new Stop('provider', 'inbox-down', `${REASONS['inbox-down']}${r.status ? `: ${r.status}` : ''}`);
        await sleep(POLL_MS);
      }
    };

    // The ids already in the inbox: none of them is this attempt's mail.
    const seen = new Set((await read()).messages.map((m) => m.message_id));

    log('sign-in: opening the sign-in window');
    const popupP = page.waitForEvent('popup', { timeout: STEP_MS });
    // Handled now, so a click that fails first leaves no unhandled rejection behind.
    popupP.catch(() => undefined);
    await page.click(SEL.login, { timeout: STEP_MS });
    const popup = await popupP;
    if (popup.video()) throw new Stop('ours', 'recording-on', 'refused: the sign-in window records video');
    await popup.waitForSelector(SEL.addressOrChooser, { state: 'visible', timeout: STEP_MS });
    if (!(await popup.$(SEL.address))) {
      await popup.click(SEL.chooserEmail, { timeout: STEP_MS });
      await popup.waitForSelector(SEL.address, { state: 'visible', timeout: STEP_MS });
    }
    popupOnAuth(popup);
    await discardTrace(page);
    await popup.fill(SEL.address, s.inbox, { timeout: STEP_MS });
    const askedAt = now();
    await popup.click(SEL.send, { timeout: STEP_MS });
    await popup.waitForSelector(SEL.code, { state: 'visible', timeout: STEP_MS });
    log('sign-in: code asked for; waiting for the mail');

    const until = Math.min(askedAt + MAIL_WAIT_MS, deadline - SIGNED_IN_RESERVE_MS);
    while (code === null && now() < until) {
      await sleep(POLL_MS);
      const r = await read(new Date(askedAt - 60_000));
      const mail = pickMail(r.messages, { from, inbox: s.inbox, after: askedAt, seen });
      if (mail) {
        code = codeIn(mail.preview);
        if (!code) throw new Stop('ours', 'no-code', REASONS['no-code']);
        log(`sign-in: mail arrived after ${Math.round((now() - askedAt) / 1000)} s`);
      } else for (const m of r.messages) seen.add(m.message_id);
    }
    if (code === null) throw new Stop('provider', 'mail-late', REASONS['mail-late']);

    // Again just before the code goes in: the same window on the same origin, nothing recording it.
    if (popup.isClosed()) throw new Stop('ours', 'page', `${REASONS.page}: the sign-in window closed before the code`);
    popupOnAuth(popup);
    assertNoRecorder(page, ctx);
    if (popup.video()) throw new Stop('ours', 'recording-on', 'refused: the sign-in window records video');
    await discardTrace(page);
    await popup.fill(SEL.code, code, { timeout: STEP_MS });
    try {
      await popup.click(SEL.verify, { timeout: STEP_MS });
    } catch (e) {
      // The window closes itself once the code is taken; a click that ends with it closed is fine.
      if (!popup.isClosed()) throw e;
    }
    const settleMs = Math.max(1_000, Math.min(SIGNED_IN_MS, deadline - now()));
    await page.waitForSelector(SEL.settled, { state: 'attached', timeout: settleMs }).catch(() => undefined);
    const after = await page.getAttribute('body', 'data-state', { timeout: STEP_MS });
    if (after !== 'signed-in') throw new Stop('ours', 'not-signed-in', REASONS['not-signed-in']);
    return done(false);
  } catch (e) {
    const stop = e instanceof Stop ? e : new Stop('ours', 'page', `${REASONS.page}: ${describeError(e)}`);
    // Redacted on each way out separately: the log line and the result's line.
    const raw = `sign-in failed: ${stop.reason}`;
    log(raw);
    return { ok: false, verdict: stop.verdict, failure: stop.failure, inboxReads: reads, line: redact(raw).slice(0, MAX_LINE) };
  }
}
