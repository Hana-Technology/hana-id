// The runner's seam (`runner/signin-seam.ts`) onto the core (signin.ts). The seam carries the env's name and origins;
// the inbox secret's path and the issuer's sender come from the repo and the env manifest here. The core's result is
// mapped onto the runner's verdicts, its line goes to the run's log, and a sign-in returns the EVM address the test
// calls page shows in `[data-address]`.
import { loadEnv } from '@hana-id/env';
import type { Page } from '@playwright/test';
import { mainCheckoutRoot } from '../profiles.ts';
import type { SignIn, SignInContext, SignInResult } from '../signin-seam.ts';
import { AGENTMAIL_HOST } from './agentmail.ts';
import { mailboxPath } from './mailbox.ts';
import { signInCore } from './signin.ts';
import type { CoreContext, CoreResult } from './types.ts';

/** The inbox secret's path: in the main checkout, like the runner's profiles, whichever worktree the run is from. */
export const defaultMailboxPath = (env: string, checkout?: string): string => mailboxPath(mainCheckoutRoot(checkout), env);

const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const ENV_NAME = /^[a-z0-9-]+$/u;

export interface SeamDeps {
  /** The env's `emailIssuer.from` (default: from envs/<env>.json). */
  senderOf?: (env: string) => string | undefined;
  /** The inbox secret's path (default: `.secrets/<env>/live-smoke/mailbox.json` of the main checkout). */
  mailboxPathOf?: (env: string) => string;
  /** Core test seams. */
  core?: Pick<CoreContext, 'fetch' | 'now' | 'sleep' | 'env'>;
}

const senderFromManifest = (env: string): string | undefined => loadEnv(env).emailIssuer?.from;

type Failed = Extract<SignInResult, { ok: false }>;

/** The core's failure as the runner's verdict. The reason is the core's line, already redacted. */
export function verdictFor(r: Extract<CoreResult, { ok: false }>): Failed['verdict'] {
  const reason = r.line;
  switch (r.failure) {
    case 'inbox-quota':
      return { kind: 'provider', host: AGENTMAIL_HOST, cause: 'quota', reason };
    case 'inbox-down':
    case 'mail-late':
      return { kind: 'provider', host: AGENTMAIL_HOST, cause: 'slow-or-down', reason };
    case 'budget':
      return r.verdict === 'provider' ? { kind: 'not-run-budget', host: AGENTMAIL_HOST, reason } : { kind: 'harness', reason };
    // The test setup, not the product: the secret file, the key, a recorder, a mail the helper can't read.
    case 'secret-file':
    case 'inbox-key':
    case 'recording-on':
    case 'no-code':
      return { kind: 'harness', reason };
    // The page, the sign-in window or the vault.
    case 'wrong-origin':
    case 'page':
    case 'not-signed-in':
      return { kind: 'ours', reason };
  }
}

/** Builds the runner's `signIn` (tests pass their own deps; `signIn` below uses the real ones). */
export function makeSignIn(deps: SeamDeps = {}): SignIn {
  return async (page: Page, ctx: SignInContext): Promise<SignInResult> => {
    const say = (line: string) => {
      try {
        ctx.log(line);
      } catch {
        // A log that throws must not end the sign-in.
      }
    };
    try {
      if (!ENV_NAME.test(ctx.env)) return { ok: false, verdict: { kind: 'harness', reason: 'sign-in: the env name is not one of envs/' } };
      let from: string | undefined;
      try {
        from = (deps.senderOf ?? senderFromManifest)(ctx.env);
      } catch {
        from = undefined;
      }
      if (!from) return { ok: false, verdict: { kind: 'harness', reason: 'sign-in: the env manifest has no emailIssuer.from' } };
      const r = await signInCore(page, {
        mailboxPath: (deps.mailboxPathOf ?? defaultMailboxPath)(ctx.env),
        expectedFrom: from,
        authOrigin: ctx.origins.authOrigin,
        pageOrigin: ctx.pageOrigin,
        contextOptions: ctx.contextOptions,
        budget: ctx.budget,
        timeoutMs: ctx.timeoutMs,
        log: say,
        ...deps.core,
      });
      if (!r.ok) return { ok: false, verdict: verdictFor(r) };
      const shown = (await page.textContent('[data-address]', { timeout: 5_000 }).catch(() => null))?.trim() ?? '';
      if (!ADDRESS.test(shown)) return { ok: false, verdict: { kind: 'ours', reason: 'sign-in: signed in, but the page shows no EVM address' } };
      say(`sign-in: ${r.line}`);
      return { ok: true, address: shown as `0x${string}` };
    } catch {
      // The core never throws; this is the seam's own guard, and it names nothing it caught.
      return { ok: false, verdict: { kind: 'harness', reason: 'sign-in: the helper failed unexpectedly' } };
    }
  };
}

/** What the runner loads (runner/main.ts). */
export const signIn: SignIn = makeSignIn();
