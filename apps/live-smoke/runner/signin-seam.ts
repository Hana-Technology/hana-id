// The sign-in step's seam. The runner calls `signIn` when the test calls page shows `body[data-state="signed-out"]`
// (a kept profile usually stays signed in, so most runs never call it). The real one lives in ./signin/ (built and
// reviewed on its own: it reads the mailbox); the runner's tests use fakes.
//
// A sign-in must never log, return or write a code, a token or a key: the result carries the EVM address only.
import type { BrowserContextOptions, Page } from '@playwright/test';
import type { EngineName } from './engines.ts';
import type { SmokeOrigins } from './origins.ts';
import type { Verdict } from './verdicts.ts';

export interface SignInContext {
  /** The env's name (envs/<env>.json). */
  env: string;
  engine: EngineName;
  /** The env's origins and hosts, from the manifest. */
  origins: SmokeOrigins;
  /** The vault's origin (envs/<env>.json `vaultOrigin`). */
  vaultOrigin: string;
  /** The test calls page's loopback origin (`http://localhost:<port>`, the test app's only origin). */
  pageOrigin: string;
  /**
   * The options the browser context was made with (run.ts SMOKE_CONTEXT_OPTIONS plus `headless`): never a video, a
   * HAR, a trace or a screencast. The helper checks them.
   */
  contextOptions: Readonly<BrowserContextOptions & { headless: boolean }>;
  /** The run's call budget: true and one call counted when `host` may be called once more, false when it may not. */
  budget: { take(host: string): boolean };
  /** The longest the step may take, in ms; the runner gives up after it (a harness verdict). */
  timeoutMs: number;
  /** One line for the run's log. Never a code, a token, an address of a mailbox or a key. */
  log(line: string): void;
}

export type SignInResult =
  /** Signed in: the page shows `body[data-state="signed-in"]` and this address in `[data-address]`. */
  | { ok: true; address: `0x${string}` }
  /** Not signed in, and why: ours, a provider (the mail service, the issuer's limits) or the harness. */
  | { ok: false; verdict: Exclude<Verdict, { kind: 'passed' }> };

export type SignIn = (page: Page, ctx: SignInContext) => Promise<SignInResult>;

/** The stand-in while no sign-in helper is present: a run on a profile that is signed out gets this verdict. */
export const NO_SIGN_IN: SignIn = async () => ({ ok: false, verdict: { kind: 'owed-by-hand', reason: 'the profile is signed out and no sign-in helper is installed (runner/signin/): sign in once by hand' } });
