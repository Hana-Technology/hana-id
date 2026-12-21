// The sign-in helper's own types: the core (signin.ts) takes these; seam.ts maps the runner's seam
// (`runner/signin-seam.ts`) onto them. `SignInPage` is the part of Playwright's `Page` the core uses, so a real page
// passes as is (test/playwright.test.ts checks it against a real one).

/** The part of a Playwright `Page` the helper uses (the login page and the sign-in popup alike). */
export interface SignInPage {
  url(): string;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  waitForSelector(selector: string, options?: { state?: 'attached' | 'visible'; timeout?: number }): Promise<unknown>;
  getAttribute(selector: string, name: string, options?: { timeout?: number }): Promise<string | null>;
  $(selector: string): Promise<unknown>;
  textContent(selector: string, options?: { timeout?: number }): Promise<string | null>;
  waitForEvent(event: 'popup', options?: { timeout?: number }): Promise<SignInPage>;
  isClosed(): boolean;
  /** Non-null when the context records video: the helper refuses to type into a recorded window. */
  video(): unknown;
  /** `stop()` with no path discards any trace in progress and never throws: the helper calls it before typing. */
  context(): { tracing: { stop(options?: { path?: string }): Promise<void> } };
}

/**
 * The options the runner created the browser context with, as it passed them to Playwright. The helper refuses unless
 * neither recorder is set: a video or a HAR file would hold the address and the code. (A trace or a screencast can't
 * be detected in Playwright, so the runner never starts one; the helper discards any trace as a second guard.)
 */
export interface CoreContextOptions {
  recordVideo?: unknown;
  recordHar?: unknown;
}

/** What the runner gives the helper. */
export interface CoreContext {
  /** Absolute path of `.secrets/<env>/live-smoke/mailbox.json` (`mailboxPath`). Read at run time, never cached. */
  mailboxPath: string;
  /** The env manifest's `emailIssuer.from` (`Name <address>`): only mail from this address is read. */
  expectedFrom: string;
  /**
   * The env manifest's `authOrigin`: the sign-in window (`{authOrigin}/login`, then `/login/email`) must be on it
   * before the address and again before the code is typed.
   */
  authOrigin: string;
  /** The test calls page's loopback origin (`http://localhost:5176`): the page must be on it before Sign in is clicked. */
  pageOrigin: string;
  /** The options the browser context was created with (`CoreContextOptions`). Required. */
  contextOptions: CoreContextOptions;
  /** The provider budget (runner core): false means the inbox host's cap is reached, so no more reads. Required. */
  budget: { take(host: string): boolean };
  /** Progress lines for the report: fixed words only, never an address, a key, a code or a mail's text. */
  log?: (line: string) => void;
  /** The runner's limit for the whole step, in ms: the mail wait ends early enough to leave the code its time. */
  timeoutMs?: number;
  /** Test seams. `env` defaults to `process.env` (read for Playwright's debug switches). */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Why a sign-in failed. `ours` is something on our side (the secret file, a recorder, an origin, the page or the
 * vault); `provider` is the mail service or SendGrid (late mail, a refusal, the service down).
 */
export type SignInFailure =
  | 'secret-file'
  | 'recording-on'
  | 'wrong-origin'
  | 'inbox-key'
  | 'inbox-quota'
  | 'inbox-down'
  | 'budget'
  | 'mail-late'
  | 'no-code'
  | 'page'
  | 'not-signed-in';

export type CoreResult =
  | { ok: true; seconds: number; alreadySignedIn: boolean; inboxReads: number; line: string }
  | { ok: false; verdict: 'ours' | 'provider'; failure: SignInFailure; inboxReads: number; line: string };
