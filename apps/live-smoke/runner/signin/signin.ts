// The live smoke test's sign-in: the ordinary email login, into a test inbox the runner can read. No sign-in code of
// its own in the product: it clicks what a person clicks and types what a person types.
//
//   1. Refuses if the browser records anything (video, or a Playwright trace in progress, which it stops unsaved).
//   2. Reads the inbox secret (0600, this user's, a regular file) and reads the inbox once: a refused key fails here,
//      before a code is spent, and the ids already there are never taken.
//   3. Clicks `[data-action="login"]` on the test calls page, types the inbox address in the popup, asks for a code.
//   4. Reads the inbox every few seconds for up to a minute, through the one call the key allows, for a mail stamped
//      after the code was asked for, from the manifest's sender, to the inbox, with the sign-in subject. One "Resend
//      code" at most. A 401/403 is the key, a 429 a quota: either stops at once, never retried.
//   5. Checks again that nothing records, types the code and waits for `body[data-state="signed-in"]`.
//
// What it says: progress lines in fixed words, and a result whose only text is "signed in in N s" or a failure
// reason. The key, the address and the code never reach a log line, a result or an error (redact.ts, the second
// guard); no screenshot is taken.
import { AGENTMAIL_HOST, addressOf, codeIn, pickMail, readInbox, type InboxRead } from './agentmail.ts';
import { MailboxFileError, readMailboxSecret, type MailboxSecret } from './mailbox.ts';
import { describeError, redactor } from './redact.ts';
import type { SignInContext, SignInFailure, SignInPage, SignInResult } from './types.ts';

export const SEL = {
  state: 'body[data-state]',
  signedIn: 'body[data-state="signed-in"]',
  settled: 'body[data-state="signed-in"], body[data-state="error"]',
  login: '[data-action="login"]',
  chooserEmail: '#continue-email',
  address: '#email-address',
  addressOrChooser: '#email-address, #continue-email',
  send: '#email-send',
  code: '#email-code',
  verify: '#email-verify',
  resend: '#email-resend',
} as const;

/** How long one wait for the mail lasts, and how often the inbox is read meanwhile. */
export const MAIL_WAIT_MS = 60_000;
export const POLL_MS = 3_000;
/** The most inbox reads one sign-in makes: the first read, then two waits (the second after one resend). */
export const MAX_INBOX_READS = 1 + 2 * Math.ceil(MAIL_WAIT_MS / POLL_MS);
/** Consecutive failed reads (network or 5xx) before the service counts as down. */
const MAX_DOWN_IN_A_ROW = 3;
const STEP_MS = 20_000;
/** From the code typed to the page signed in (the vault verifies, reads the chain and derives the key). */
export const SIGNED_IN_MS = 90_000;

class Stop extends Error {
  constructor(readonly verdict: 'ours' | 'provider', readonly failure: SignInFailure, readonly reason: string) {
    super(reason);
  }
}

const REASONS: Record<SignInFailure, string> = {
  'secret-file': 'the inbox secret file was refused',
  'recording-on': 'a recording was on during sign-in',
  'inbox-key': 'the inbox key was refused (check the inbox key in the secret file)',
  'inbox-quota': 'provider: quota (the inbox service refused with a limit; no more reads this run)',
  'inbox-down': 'provider: mail (the inbox service did not answer)',
  budget: 'not run: budget (the inbox host’s cap for this run is reached)',
  'mail-late': 'provider: mail (no sign-in mail arrived in time)',
  'no-code': 'the sign-in mail’s preview held no single 6-digit code',
  page: 'the sign-in window did not go as expected',
  'not-signed-in': 'the page did not reach signed-in after the code',
};

/** Fails if anything records the page: a video, or a trace (which is then stopped and discarded, never saved). */
async function assertNotRecording(page: SignInPage): Promise<void> {
  if (page.video()) throw new Stop('ours', 'recording-on', 'refused: the browser records video; sign in only in a context without video');
  let wasTracing = true;
  try {
    // No path: whatever was traced is dropped, not written.
    await page.context().tracing.stop();
  } catch (e) {
    if (e instanceof Error && /must start tracing/iu.test(e.message)) wasTracing = false;
    else throw new Stop('ours', 'recording-on', 'refused: could not confirm that tracing is off');
  }
  if (wasTracing) throw new Stop('ours', 'recording-on', 'refused: tracing was on (stopped and discarded); start tracing only after sign-in');
}

export async function signIn(page: SignInPage, ctx: SignInContext): Promise<SignInResult> {
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const f = ctx.fetch ?? fetch;
  const t0 = now();
  let reads = 0;
  let secret: MailboxSecret | null = null;
  let code: string | null = null;
  const redact = (t: string) => redactor([secret?.apiKey, secret?.inbox, code])(t);
  const log = (line: string) => ctx.log?.(redact(line));
  const done = (alreadySignedIn: boolean): SignInResult => {
    const seconds = Math.round((now() - t0) / 1000);
    return { ok: true, seconds, alreadySignedIn, inboxReads: reads, line: alreadySignedIn ? 'already signed in' : `signed in in ${seconds} s` };
  };

  try {
    // A kept profile may still hold a session.
    await page.waitForSelector(SEL.state, { state: 'attached', timeout: STEP_MS });
    const state = await page.getAttribute('body', 'data-state', { timeout: STEP_MS });
    if (state === 'signed-in') return done(true);

    await assertNotRecording(page);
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
        if (reads >= MAX_INBOX_READS || (ctx.budget && !ctx.budget.take(AGENTMAIL_HOST))) throw new Stop('provider', 'budget', REASONS.budget);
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
    await page.click(SEL.login, { timeout: STEP_MS });
    const popup = await popupP;
    if (popup.video()) throw new Stop('ours', 'recording-on', 'refused: the sign-in window records video');
    await popup.waitForSelector(SEL.addressOrChooser, { state: 'visible', timeout: STEP_MS });
    if (!(await popup.$(SEL.address))) {
      await popup.click(SEL.chooserEmail, { timeout: STEP_MS });
      await popup.waitForSelector(SEL.address, { state: 'visible', timeout: STEP_MS });
    }
    await popup.fill(SEL.address, s.inbox, { timeout: STEP_MS });
    let askedAt = now();
    await popup.click(SEL.send, { timeout: STEP_MS });
    await popup.waitForSelector(SEL.code, { state: 'visible', timeout: STEP_MS });
    log('sign-in: code asked for; waiting for the mail');

    const waitForCode = async (after: number): Promise<string | null> => {
      const until = after + MAIL_WAIT_MS;
      while (now() < until) {
        await sleep(POLL_MS);
        const r = await read(new Date(after - 60_000));
        const mail = pickMail(r.messages, { from, inbox: s.inbox, after, seen });
        if (mail) {
          const c = codeIn(mail.preview);
          if (!c) throw new Stop('ours', 'no-code', REASONS['no-code']);
          log(`sign-in: mail arrived after ${Math.round((now() - after) / 1000)} s`);
          return c;
        }
        for (const m of r.messages) seen.add(m.message_id);
      }
      return null;
    };

    code = await waitForCode(askedAt);
    if (!code) {
      // One more code at most, once the window allows it.
      if (popup.isClosed() || !(await popup.isEnabled(SEL.resend, { timeout: STEP_MS }).catch(() => false))) throw new Stop('provider', 'mail-late', REASONS['mail-late']);
      log('sign-in: no mail yet; asking for one more code');
      askedAt = now();
      await popup.click(SEL.resend, { timeout: STEP_MS });
      code = await waitForCode(askedAt);
      if (!code) throw new Stop('provider', 'mail-late', REASONS['mail-late']);
    }

    // Again just before the code goes in: nothing may record it.
    await assertNotRecording(page);
    if (popup.video()) throw new Stop('ours', 'recording-on', 'refused: the sign-in window records video');
    await popup.fill(SEL.code, code, { timeout: STEP_MS });
    try {
      await popup.click(SEL.verify, { timeout: STEP_MS });
    } catch (e) {
      // The window closes itself once the code is taken; a click that ends with it closed is fine.
      if (!popup.isClosed()) throw e;
    }
    await page.waitForSelector(SEL.settled, { state: 'attached', timeout: SIGNED_IN_MS }).catch(() => undefined);
    const after = await page.getAttribute('body', 'data-state', { timeout: STEP_MS });
    if (after !== 'signed-in') throw new Stop('ours', 'not-signed-in', REASONS['not-signed-in']);
    return done(false);
  } catch (e) {
    const stop = e instanceof Stop ? e : new Stop('ours', 'page', `${REASONS.page}: ${describeError(e, redact)}`);
    return { ok: false, verdict: stop.verdict, failure: stop.failure, inboxReads: reads, line: `sign-in failed: ${redact(stop.reason)}` };
  }
}
