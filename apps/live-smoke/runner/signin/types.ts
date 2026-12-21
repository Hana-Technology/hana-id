// The sign-in helper's types. The runner core owns the seam (`runner/signin-seam.ts`); until the two branches meet,
// these are the shapes this helper takes and gives, kept structurally compatible with Playwright's `Page` so a real
// page passes as is.

/** The part of a Playwright `Page` the helper uses (the login page and the sign-in popup alike). */
export interface SignInPage {
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  waitForSelector(selector: string, options?: { state?: 'attached' | 'visible'; timeout?: number }): Promise<unknown>;
  getAttribute(selector: string, name: string, options?: { timeout?: number }): Promise<string | null>;
  isEnabled(selector: string, options?: { timeout?: number }): Promise<boolean>;
  $(selector: string): Promise<unknown>;
  waitForEvent(event: 'popup', options?: { timeout?: number }): Promise<SignInPage>;
  isClosed(): boolean;
  /** Non-null when the context records video: the helper refuses to type into a recorded window. */
  video(): unknown;
  context(): { tracing: { stop(options?: { path?: string }): Promise<void> } };
}

/** What the runner gives the helper. */
export interface SignInContext {
  /** Absolute path of `.secrets/<env>/live-smoke/mailbox.json` (`mailboxPath`). Read at run time, never cached. */
  mailboxPath: string;
  /** The env manifest's `emailIssuer.from` (`Name <address>`): only mail from this address is read. */
  expectedFrom: string;
  /** Progress lines for the report: fixed words only, never an address, a key, a code or a mail's text. */
  log?: (line: string) => void;
  /** The provider budget (runner core): false means the inbox host's cap is reached, so no more reads. */
  budget?: { take(host: string): boolean };
  /** Test seams. */
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Why a sign-in failed. `ours` is something on our side (the secret file, the recording, the page or the vault);
 * `provider` is the mail service or SendGrid (late mail, a refusal, the service down).
 */
export type SignInFailure =
  | 'secret-file'
  | 'recording-on'
  | 'inbox-key'
  | 'inbox-quota'
  | 'inbox-down'
  | 'budget'
  | 'mail-late'
  | 'no-code'
  | 'page'
  | 'not-signed-in';

export type SignInResult =
  | { ok: true; seconds: number; alreadySignedIn: boolean; inboxReads: number; line: string }
  | { ok: false; verdict: 'ours' | 'provider'; failure: SignInFailure; inboxReads: number; line: string };
